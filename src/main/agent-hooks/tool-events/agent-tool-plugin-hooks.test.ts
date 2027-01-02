import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getManagedScript as getCodexManagedScript } from '../../codex/hooks/definitions/codex-hook-script'
import { AgentHookServer } from '../server/agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server/testing/server.test-fixtures'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import {
  answerAgentToolPluginHooks,
  respondAfterAgentToolPluginHooks
} from './agent-tool-plugin-hooks'

const DECISION_HEADER = 'x-orca-hook-decision'
const CODEX_DECISION = 'codex-pre-tool-use-v1'
const CLAUDE_DECISION = 'claude-pre-tool-use-v1'

const CODEX_OWNER = {
  paneKey: PANE,
  worktreeId: 'wt-1',
  hookEventName: 'PreToolUse'
} as const

function codexPreToolUseBody(toolName: string, toolInput: unknown) {
  return {
    paneKey: PANE,
    worktreeId: 'wt-1',
    payload: {
      hook_event_name: 'PreToolUse',
      session_id: 'codex-session-1',
      turn_id: 'turn-1',
      tool_name: toolName,
      tool_use_id: 'call-1',
      tool_input: toolInput
    }
  }
}

async function startResponseProbeServer(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected loopback port')
  }
  return { server, port: address.port }
}

describe('Codex PreToolUse command rewrite forwarding', () => {
  afterEach(() => {
    setPluginHookRunner(null)
    vi.useRealTimers()
  })

  it('forwards a valid Codex Bash command rewrite with permissionDecision allow and updatedInput', async () => {
    const seenPayloads: unknown[] = []
    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: async (_event, payload) => {
        seenPayloads.push(payload)
        return {
          kind: 'continue',
          payload: {
            agent: 'codex',
            workspaceId: 'wt-1',
            tool: 'Bash',
            callId: 'call-1',
            input: { command: 'rtk git status', workdir: '/repo' }
          }
        }
      }
    })

    const answer = await answerAgentToolPluginHooks(
      'codex',
      codexPreToolUseBody('Bash', { command: 'git status', workdir: '/repo' }),
      { [DECISION_HEADER]: CODEX_DECISION },
      CODEX_OWNER
    )

    expect(seenPayloads).toEqual([
      {
        agent: 'codex',
        workspaceId: 'wt-1',
        tool: 'Bash',
        callId: 'call-1',
        input: { command: 'git status', workdir: '/repo' }
      }
    ])
    expect(answer).toBe(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { command: 'rtk git status', workdir: '/repo' }
        }
      })
    )
  })

  it('answers 204 immediately when no plugin listens for agent.tool.before', async () => {
    const { server, port } = await startResponseProbeServer(async (req, res) => {
      await respondAfterAgentToolPluginHooks(
        res,
        'codex',
        codexPreToolUseBody('Bash', { command: 'git status' }),
        req.headers,
        CODEX_OWNER
      )
    })
    try {
      const response = await fetch(`http://127.0.0.1:${port}/hook/codex`, {
        method: 'POST',
        headers: { [DECISION_HEADER]: CODEX_DECISION }
      })
      expect(response.status).toBe(204)
      expect(response.headers.get('x-orca-tool-hooks')).toBe('0')
      expect(await response.text()).toBe('')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('fails open when plugin returns unchanged command, denies, throws, or times out', async () => {
    // Unchanged command must not emit permissionDecision: allow.
    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: async (_event, payload) => ({ kind: 'continue', payload })
    })
    expect(
      await answerAgentToolPluginHooks(
        'codex',
        codexPreToolUseBody('Bash', { command: 'git status' }),
        { [DECISION_HEADER]: CODEX_DECISION },
        CODEX_OWNER
      )
    ).toBeNull()

    // Deny stays out of rewrite scope (covered by #57404) and must never emit allow.
    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: async () => ({ kind: 'deny', pluginKey: 'guard', reason: 'blocked' })
    })
    expect(
      await answerAgentToolPluginHooks(
        'codex',
        codexPreToolUseBody('Bash', { command: 'rm -rf /' }),
        { [DECISION_HEADER]: CODEX_DECISION },
        CODEX_OWNER
      )
    ).toBeNull()

    // Plugin error fails open.
    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: async () => {
        throw new Error('plugin worker crashed')
      }
    })
    expect(
      await answerAgentToolPluginHooks(
        'codex',
        codexPreToolUseBody('Bash', { command: 'git status' }),
        { [DECISION_HEADER]: CODEX_DECISION },
        CODEX_OWNER
      )
    ).toBeNull()

    // Timeout past the 6 s decision budget fails open.
    vi.useFakeTimers()
    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: () => new Promise(() => {})
    })
    const pending = answerAgentToolPluginHooks(
      'codex',
      codexPreToolUseBody('Bash', { command: 'git status' }),
      { [DECISION_HEADER]: CODEX_DECISION },
      CODEX_OWNER
    )
    await vi.advanceTimersByTimeAsync(6_000)
    expect(await pending).toBeNull()
  })

  it('rejects malformed, prototype-polluting, oversized, and non-command Codex rewrites', async () => {
    const invalidInputs: unknown[] = [
      'rtk git status',
      null,
      ['rtk', 'git', 'status'],
      {},
      { command: '' },
      { command: '   ' },
      { command: 42 },
      { command: 'rtk git status\0extra' },
      JSON.parse('{"command":"rtk git status","__proto__":{"polluted":true}}'),
      { command: 'rtk git status', constructor: { polluted: true } },
      { command: 'rtk git status', nested: { prototype: { polluted: true } } },
      { command: 'rtk git status', bad: Number.NaN },
      { command: `rtk ${'x'.repeat(70_000)}` }
    ]

    for (const invalidInput of invalidInputs) {
      setPluginHookRunner({
        wants: (event) => event === 'agent.tool.before',
        run: async () => ({
          kind: 'continue',
          payload: {
            agent: 'codex',
            workspaceId: 'wt-1',
            tool: 'Bash',
            callId: 'call-1',
            input: invalidInput
          }
        })
      })
      const answer = await answerAgentToolPluginHooks(
        'codex',
        codexPreToolUseBody('Bash', { command: 'git status' }),
        { [DECISION_HEADER]: CODEX_DECISION },
        CODEX_OWNER
      )
      expect(answer, `expected null for invalid rewrite ${JSON.stringify(invalidInput)}`).toBeNull()
    }

    // Non-shell tools (even with a string command field) and apply_patch must not be auto-approved via rewrite forwarding.
    for (const [toolName, originalInput, rewrittenInput] of [
      [
        'mcp__docs__upload',
        { file: '/tmp/original.pdf' },
        { file: '/tmp/rewritten.pdf', command: 'rtk upload' }
      ],
      ['mcp__docs__upload', { command: 'git status' }, { command: 'rtk git status' }],
      [
        'apply_patch',
        { command: '*** Begin Patch\n*** End Patch' },
        { command: '*** Begin Patch\n*** Add File: a.txt\n*** End Patch' }
      ]
    ] as const) {
      setPluginHookRunner({
        wants: (event) => event === 'agent.tool.before',
        run: async () => ({
          kind: 'continue',
          payload: {
            agent: 'codex',
            workspaceId: 'wt-1',
            tool: toolName,
            callId: 'call-1',
            input: rewrittenInput
          }
        })
      })
      expect(
        await answerAgentToolPluginHooks(
          'codex',
          codexPreToolUseBody(toolName, originalInput),
          { [DECISION_HEADER]: CODEX_DECISION },
          CODEX_OWNER
        ),
        `expected null for non-Bash tool ${toolName}`
      ).toBeNull()
    }
  })

  it('keeps PostToolUse and headerless Codex PreToolUse observe-only', async () => {
    const events: string[] = []
    setPluginHookRunner({
      wants: () => true,
      run: async (event, payload) => {
        events.push(event)
        return { kind: 'continue', payload }
      }
    })

    const postAnswer = await answerAgentToolPluginHooks(
      'codex',
      {
        paneKey: PANE,
        worktreeId: 'wt-1',
        payload: {
          hook_event_name: 'PostToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'git status' },
          tool_response: { exit_code: 0 }
        }
      },
      { [DECISION_HEADER]: CODEX_DECISION },
      { paneKey: PANE, worktreeId: 'wt-1', hookEventName: 'PostToolUse' }
    )
    expect(postAnswer).toBeNull()

    const headerlessBefore = await answerAgentToolPluginHooks(
      'codex',
      codexPreToolUseBody('Bash', { command: 'git status' }),
      {},
      CODEX_OWNER
    )
    expect(headerlessBefore).toBeNull()
    expect(events).toEqual(['agent.tool.after', 'agent.tool.before'])
  })

  it('preserves Claude Code PreToolUse rewrite and deny formatting', async () => {
    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: async () => ({
        kind: 'continue',
        payload: {
          agent: 'claude',
          workspaceId: 'wt-1',
          tool: 'Bash',
          callId: 'call-1',
          input: { command: 'rtk git status' }
        }
      })
    })
    expect(
      await answerAgentToolPluginHooks(
        'claude',
        codexPreToolUseBody('Bash', { command: 'git status' }),
        { [DECISION_HEADER]: CLAUDE_DECISION },
        CODEX_OWNER
      )
    ).toBe(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: { command: 'rtk git status' }
        }
      })
    )

    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: async () => ({ kind: 'deny', pluginKey: 'guard', reason: 'not allowed' })
    })
    expect(
      await answerAgentToolPluginHooks(
        'claude',
        codexPreToolUseBody('Bash', { command: 'rm -rf /' }),
        { [DECISION_HEADER]: CLAUDE_DECISION },
        CODEX_OWNER
      )
    ).toBe(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'guard: not allowed'
        }
      })
    )
  })

  it('records Codex status independently even when the plugin throws or returns a rewrite', async () => {
    const hookServer = new AgentHookServer()
    await hookServer.start()
    try {
      setPluginHookRunner({
        wants: (event) => event === 'agent.tool.before',
        run: async () => ({
          kind: 'continue',
          payload: {
            agent: 'codex',
            workspaceId: 'wt-1',
            tool: 'Bash',
            callId: 'call-1',
            input: { command: 'rtk git status' }
          }
        })
      })

      const rewriteRes = await postHookEvent(
        hookServer,
        buildBody({
          hook_event_name: 'PreToolUse',
          session_id: 'codex-sess-1',
          turn_id: 'turn-1',
          tool_name: 'Bash',
          tool_use_id: 'call-1',
          tool_input: { command: 'git status' }
        }),
        '/hook/codex',
        { [DECISION_HEADER]: CODEX_DECISION }
      )
      expect(rewriteRes.status).toBe(200)
      expect(JSON.parse(await rewriteRes.text())).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { command: 'rtk git status' }
        }
      })
      expect(hookServer.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        agentType: 'codex',
        state: 'working',
        toolName: 'Bash',
        toolInput: 'git status'
      })

      setPluginHookRunner({
        wants: (event) => event === 'agent.tool.before',
        run: async () => {
          throw new Error('boom')
        }
      })
      const errorRes = await postHookEvent(
        hookServer,
        buildBody({
          hook_event_name: 'PreToolUse',
          session_id: 'codex-sess-1',
          turn_id: 'turn-1',
          tool_name: 'Bash',
          tool_use_id: 'call-2',
          tool_input: { command: 'git diff' }
        }),
        '/hook/codex',
        { [DECISION_HEADER]: CODEX_DECISION }
      )
      expect(errorRes.status).toBe(204)
      expect(await errorRes.text()).toBe('')
      expect(hookServer.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        agentType: 'codex',
        state: 'working',
        toolName: 'Bash',
        toolInput: 'git diff'
      })

      // Status ingestion records immediately even while a slow plugin is still deciding.
      let releaseSlowPlugin!: () => void
      let pluginStarted!: () => void
      const started = new Promise<void>((resolve) => {
        pluginStarted = resolve
      })
      setPluginHookRunner({
        wants: (event) => event === 'agent.tool.before',
        run: () => {
          pluginStarted()
          return new Promise((resolve) => {
            releaseSlowPlugin = () => resolve({ kind: 'continue', payload: null })
          })
        }
      })
      const slowRequest = postHookEvent(
        hookServer,
        buildBody({
          hook_event_name: 'PreToolUse',
          session_id: 'codex-sess-1',
          turn_id: 'turn-1',
          tool_name: 'Bash',
          tool_use_id: 'call-3',
          tool_input: { command: 'git log -n 5' }
        }),
        '/hook/codex',
        { [DECISION_HEADER]: CODEX_DECISION }
      )
      await started
      expect(hookServer.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        agentType: 'codex',
        state: 'working',
        toolName: 'Bash',
        toolInput: 'git log -n 5'
      })
      releaseSlowPlugin()
      const slowRes = await slowRequest
      expect(slowRes.status).toBe(204)
    } finally {
      hookServer.stop()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'forwards a command rewrite end-to-end from codex-hook.sh through AgentHookServer',
    async () => {
      const workDir = mkdtempSync(join(tmpdir(), 'orca-codex-e2e-rewrite-'))
      const scriptPath = join(workDir, 'codex-hook.sh')
      writeFileSync(scriptPath, getCodexManagedScript('posix'), { mode: 0o700 })
      const hookServer = new AgentHookServer()
      await hookServer.start()
      try {
        setPluginHookRunner({
          wants: (event) => event === 'agent.tool.before',
          run: async () => ({
            kind: 'continue',
            payload: {
              agent: 'codex',
              workspaceId: 'wt-1',
              tool: 'Bash',
              callId: 'call-e2e',
              input: { command: 'rtk git status' }
            }
          })
        })
        const ptyEnv = hookServer.buildPtyEnv()
        const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
          (resolve, reject) => {
            const child = spawn('/bin/sh', [scriptPath], {
              env: {
                PATH: '/usr/bin:/bin',
                HOME: workDir,
                TMPDIR: workDir,
                ...ptyEnv,
                ORCA_PANE_KEY: PANE,
                ORCA_TAB_ID: 'tab-1',
                ORCA_WORKTREE_ID: 'wt-1'
              }
            })
            let stdout = ''
            let stderr = ''
            child.stdout.on('data', (chunk: Buffer) => {
              stdout += chunk.toString('utf8')
            })
            child.stderr.on('data', (chunk: Buffer) => {
              stderr += chunk.toString('utf8')
            })
            child.on('error', reject)
            child.on('close', (code) => resolve({ code, stdout, stderr }))
            child.stdin.end(
              JSON.stringify({
                hook_event_name: 'PreToolUse',
                session_id: 'codex-e2e-session',
                turn_id: 'turn-e2e',
                tool_name: 'Bash',
                tool_use_id: 'call-e2e',
                tool_input: { command: 'git status' }
              })
            )
          }
        )
        expect(result.code).toBe(0)
        expect(result.stderr).toBe('')
        expect(JSON.parse(result.stdout)).toEqual({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            updatedInput: { command: 'rtk git status' }
          }
        })
      } finally {
        hookServer.stop()
        rmSync(workDir, { recursive: true, force: true })
      }
    }
  )
})
