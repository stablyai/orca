import { MessageChannel } from 'node:worker_threads'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../server/agent-hook-server'
import {
  AGENT_TOOL_DECISION_HEADER,
  CLAUDE_PERMISSION_REQUEST_DECISION,
  CLAUDE_PRE_TOOL_USE_DECISION
} from '../../../shared/agent-hook-listener/transport/agent-hook-decision-headers'
import { AgentHookIngestBatcher } from './agent-hook-ingest-batcher'
import { normalizeIngestHookRequest } from './agent-hook-ingest-normalize'
import { createAgentHookIngestHttpRuntime } from './agent-hook-ingest-http-runtime'
import { setAgentHookIngestHostSpawner } from './agent-hook-ingest-host-spawn'
import { AgentHookIngestHostClient } from './agent-hook-ingest-host-client'

type FakeHostHandle = {
  crash(code?: number): void
  dispose(): void
}

function installFakeIngestHost(options?: { batchFlushMs?: number }): {
  handles: FakeHostHandle[]
  spawnCount: () => number
} {
  const handles: FakeHostHandle[] = []
  setAgentHookIngestHostSpawner(() => {
    const channel = new MessageChannel()
    const runtime = createAgentHookIngestHttpRuntime(channel.port2, {
      batchFlushMs: options?.batchFlushMs ?? 5
    })
    let exitListener: ((code: number) => void) | null = null
    let dead = false
    const handle: FakeHostHandle = {
      crash: (code = 1) => {
        if (dead) {
          return
        }
        dead = true
        runtime.dispose()
        channel.port2.close()
        channel.port1.close()
        exitListener?.(code)
      },
      dispose: () => {
        if (dead) {
          return
        }
        dead = true
        runtime.dispose()
        channel.port2.close()
        channel.port1.close()
      }
    }
    handles.push(handle)
    return {
      port: channel.port1,
      onExit: (listener) => {
        exitListener = listener
      },
      kill: () => {
        handle.dispose()
      }
    }
  })
  return { handles, spawnCount: () => handles.length }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error('Timed out waiting for condition')
}

async function postHook(
  port: number,
  token: string,
  path: string,
  body: unknown,
  headers?: Record<string, string>
): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-orca-agent-hook-token': token,
      ...headers
    },
    body: JSON.stringify(body)
  })
}

describe('agent-hook stateless ingest host', () => {
  const tempDirs: string[] = []
  const servers: AgentHookServer[] = []

  afterEach(() => {
    setAgentHookIngestHostSpawner(null)
    for (const server of servers.splice(0)) {
      server.stop()
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pre-parses nested JSON string payloads, drops foreign OpenCode Claude hooks, and classifies blocking RPCs', () => {
    const parsed = normalizeIngestHookRequest(
      'claude',
      {
        paneKey: 'tab-1:pane-1',
        payload: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'hello' })
      },
      {},
      false
    )
    expect(parsed.drop).toBe(false)
    if (!parsed.drop) {
      expect(parsed.needsBlockingRpc).toBe(false)
      expect((parsed.hookBody as { payload: Record<string, unknown> }).payload).toEqual({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hello'
      })
    }

    const dropped = normalizeIngestHookRequest(
      'claude',
      {
        paneKey: 'tab-1:pane-1',
        payload: { hook_event_name: 'UserPromptSubmit', session_id: 'ses_abc123' }
      },
      {},
      false
    )
    expect(dropped).toEqual({ drop: true })

    const permission = normalizeIngestHookRequest(
      'claude',
      { paneKey: 'tab-1:pane-1', payload: { hook_event_name: 'PermissionRequest' } },
      { [AGENT_TOOL_DECISION_HEADER]: CLAUDE_PERMISSION_REQUEST_DECISION },
      false
    )
    expect(permission.drop).toBe(false)
    if (!permission.drop) {
      expect(permission.needsBlockingRpc).toBe(true)
    }

    const preToolNoPlugin = normalizeIngestHookRequest(
      'claude',
      { paneKey: 'tab-1:pane-1', payload: { hook_event_name: 'PreToolUse' } },
      { [AGENT_TOOL_DECISION_HEADER]: CLAUDE_PRE_TOOL_USE_DECISION },
      false
    )
    expect(preToolNoPlugin.drop).toBe(false)
    if (!preToolNoPlugin.drop) {
      expect(preToolNoPlugin.needsBlockingRpc).toBe(false)
    }

    const preToolWithPlugin = normalizeIngestHookRequest(
      'claude',
      { paneKey: 'tab-1:pane-1', payload: { hook_event_name: 'PreToolUse' } },
      { [AGENT_TOOL_DECISION_HEADER]: CLAUDE_PRE_TOOL_USE_DECISION },
      true
    )
    expect(preToolWithPlugin.drop).toBe(false)
    if (!preToolWithPlugin.drop) {
      expect(preToolWithPlugin.needsBlockingRpc).toBe(true)
    }
  })

  it('preserves hook order and coalesces statusline items within one batch window', () => {
    vi.useFakeTimers()
    try {
      const flushed: unknown[][] = []
      const batcher = new AgentHookIngestBatcher((items) => flushed.push(items), 16, 64)
      batcher.enqueue({ kind: 'hook', source: 'claude', hookBody: { seq: 1 }, statusHookGeneration: 0 })
      batcher.enqueue({
        kind: 'claude-statusline',
        statusLineEvent: null,
        modelReport: { sessionId: 's1', model: 'sonnet', paneKey: 't:p' } as never,
        statusHookGeneration: 0
      })
      batcher.enqueue({ kind: 'hook', source: 'claude', hookBody: { seq: 2 }, statusHookGeneration: 0 })
      batcher.enqueue({
        kind: 'claude-statusline',
        statusLineEvent: null,
        modelReport: { sessionId: 's1', model: 'opus', paneKey: 't:p' } as never,
        statusHookGeneration: 0
      })

      expect(flushed).toHaveLength(0)
      vi.advanceTimersByTime(16)
      expect(flushed).toHaveLength(1)
      expect(flushed[0]).toHaveLength(3)
      expect((flushed[0]![0] as { hookBody: { seq: number } }).hookBody.seq).toBe(1)
      expect((flushed[0]![2] as { hookBody: { seq: number } }).hookBody.seq).toBe(2)
      expect(
        (flushed[0]![1] as { modelReport: { model: string } }).modelReport.model
      ).toBe('opus')
      batcher.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('delivers hooks through the hosted ingest runtime and recovers via in-process fallback on crash', async () => {
    const fake = installFakeIngestHost({ batchFlushMs: 5 })
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-hook-ingest-'))
    tempDirs.push(userDataPath)

    const server = new AgentHookServer()
    servers.push(server)
    await server.start({ userDataPath, env: 'test' })

    const initialEnv = server.buildPtyEnv()
    const initialPort = Number(initialEnv.ORCA_AGENT_HOOK_PORT)
    const token = initialEnv.ORCA_AGENT_HOOK_TOKEN!
    expect(initialPort).toBeGreaterThan(0)
    expect(fake.spawnCount()).toBe(1)

    const res1 = await postHook(initialPort, token, '/hook/claude', {
      paneKey: 'tab-1:pane-1',
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      env: 'test',
      payload: {
        hook_event_name: 'UserPromptSubmit',
        prompt: 'first hosted prompt',
        session_id: '11111111-1111-4111-8111-111111111111'
      }
    })
    expect(res1.status).toBe(204)

    await waitFor(() => server.getStatusSnapshotForPane('tab-1:pane-1').length === 1)
    expect(server.getStatusSnapshotForPane('tab-1:pane-1')[0]?.state).toBe('working')

    // Crash the utility host: main immediately brings up the in-process fallback listener.
    fake.handles[0]!.crash(1)

    await waitFor(() => Number(server.buildPtyEnv().ORCA_AGENT_HOOK_PORT) !== initialPort)
    const fallbackPort = Number(server.buildPtyEnv().ORCA_AGENT_HOOK_PORT)
    expect(fallbackPort).toBeGreaterThan(0)

    // A hook sent during the restart gap lands on the fallback listener with zero state loss.
    const resGap = await postHook(fallbackPort, token, '/hook/claude', {
      paneKey: 'tab-1:pane-1',
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      env: 'test',
      payload: {
        hook_event_name: 'Stop',
        last_assistant_message: 'finished during fallback',
        session_id: '11111111-1111-4111-8111-111111111111'
      }
    })
    expect(resGap.status).toBe(204)
    expect(server.getStatusSnapshotForPane('tab-1:pane-1')[0]?.state).toBe('done')

    // The utility host restarts, rebinds a new port, and updates the endpoint file.
    await waitFor(() => fake.spawnCount() === 2)
    await waitFor(() => Number(server.buildPtyEnv().ORCA_AGENT_HOOK_PORT) !== fallbackPort)
    const recoveredPort = Number(server.buildPtyEnv().ORCA_AGENT_HOOK_PORT)
    expect(recoveredPort).toBeGreaterThan(0)
    const endpointContent = readFileSync(server.endpointFilePath!, 'utf8')
    expect(endpointContent).toContain(`ORCA_AGENT_HOOK_PORT=${recoveredPort}`)

    // Disabling hooks propagates to the live host and survives a subsequent crash/restart.
    server.setStatusHooksEnabled(false)
    const resDisabled = await postHook(recoveredPort, token, '/hook/claude', {
      paneKey: 'tab-1:pane-1',
      env: 'test',
      payload: { hook_event_name: 'UserPromptSubmit', prompt: 'ignored' }
    })
    expect(resDisabled.status).toBe(404)

    fake.handles[1]!.crash(1)
    await waitFor(() => fake.spawnCount() === 3)
    await waitFor(() => {
      const content = readFileSync(server.endpointFilePath!, 'utf8')
      return !content.includes(`ORCA_AGENT_HOOK_PORT=${recoveredPort}`)
    })
    const afterDisabledRestartPort = Number(
      readFileSync(server.endpointFilePath!, 'utf8').match(/ORCA_AGENT_HOOK_PORT=(\d+)/)?.[1] ?? 0
    )
    const resStillDisabled = await postHook(afterDisabledRestartPort, token, '/hook/claude', {
      paneKey: 'tab-1:pane-1',
      env: 'test',
      payload: { hook_event_name: 'UserPromptSubmit', prompt: 'still ignored' }
    })
    expect(resStillDisabled.status).toBe(404)
  })

  it('holds hosted Claude PermissionRequests on main and delivers the runtime decision', async () => {
    installFakeIngestHost({ batchFlushMs: 5 })
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-hook-perm-'))
    tempDirs.push(userDataPath)

    const server = new AgentHookServer()
    servers.push(server)
    server.setClaudePermissionHolds({
      observe: () => undefined,
      admit: (hold) => {
        const channel = hold.openChannel()
        setTimeout(() => {
          void channel.answer({ behavior: 'allow' })
        }, 20)
        return true
      }
    })
    await server.start({ userDataPath, env: 'test' })

    const env = server.buildPtyEnv()
    const response = await postHook(
      Number(env.ORCA_AGENT_HOOK_PORT),
      env.ORCA_AGENT_HOOK_TOKEN!,
      '/hook/claude',
      {
        paneKey: 'tab-2:pane-2',
        tabId: 'tab-2',
        worktreeId: 'wt-2',
        env: 'test',
        payload: {
          hook_event_name: 'PermissionRequest',
          tool_name: 'Bash',
          session_id: '22222222-2222-4222-8222-222222222222'
        }
      },
      { [AGENT_TOOL_DECISION_HEADER]: CLAUDE_PERMISSION_REQUEST_DECISION }
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow' }
      }
    })
  })

  it('stops restarting after hitting the crash cap', async () => {
    const handles: FakeHostHandle[] = []
    const lostEvents: boolean[] = []
    const client = new AgentHookIngestHostClient(
      () => {
        const channel = new MessageChannel()
        const runtime = createAgentHookIngestHttpRuntime(channel.port2, { batchFlushMs: 5 })
        let exitListener: ((code: number) => void) | null = null
        const handle: FakeHostHandle = {
          crash: (code = 1) => {
            runtime.dispose()
            channel.port2.close()
            channel.port1.close()
            exitListener?.(code)
          },
          dispose: () => {
            runtime.dispose()
            channel.port2.close()
            channel.port1.close()
          }
        }
        handles.push(handle)
        return {
          port: channel.port1,
          onExit: (listener) => {
            exitListener = listener
          },
          kill: () => handle.dispose()
        }
      },
      { token: 'tok', env: 'test' },
      {
        getCurrentConfig: () => ({
          statusHooksEnabled: true,
          statusHookGeneration: 0,
          pluginPreToolUseDecisionWanted: false
        }),
        onBatch: () => undefined,
        onRpc: () => undefined,
        onHostReady: () => undefined,
        onHostLost: ({ willRestart }) => {
          lostEvents.push(willRestart)
        }
      },
      { crashLimit: 3, restartBackoffMs: [10, 10, 10] }
    )

    await client.start()
    handles[0]!.crash(1)
    await waitFor(() => handles.length === 2)
    handles[1]!.crash(1)
    await waitFor(() => handles.length === 3)
    handles[2]!.crash(1)

    expect(lostEvents).toEqual([true, true, false])
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(handles.length).toBe(3)
    client.stop()
  })
})
