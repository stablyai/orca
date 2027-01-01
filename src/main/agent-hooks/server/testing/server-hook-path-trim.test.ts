import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hook-server'
import { readHostAgentProcess } from '../exits/windows-hook-agent-process'
import type { LateHookReport } from '../rows/status-subscribers'
import { GOOD_PANE, PANE, buildBody, postHookEvent } from './server.test-fixtures'
import { HOOK_REQUEST_MAX_BYTES, readRequestBody } from '#shared/agent-hook-listener/request-body'
import { isHookRequestTruncatedError } from '#shared/agent-hook-listener/transport/agent-hook-transport-interference'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import type { AgentProcessIdentity } from '#shared/agent-status/process/agent-process-presence'
import { resumeRecordFromStatus } from '#shared/agent-session/lifecycle/resume/agent-resume-record-from-status'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let root: string
let server: AgentHookServer

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-hook-path-trim-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})

afterEach(() => {
  server.stop()
  rmSync(root, { recursive: true, force: true })
})

function fakeIncomingMessage(headers: Record<string, string>): IncomingMessage {
  const req = new IncomingMessage(new Socket())
  req.headers = headers
  req.destroy = () => req
  return req
}

describe('readRequestBody', () => {
  it('reads single-chunk, multi-chunk with content-length, form-encoded, and empty bodies', async () => {
    const single = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': '15'
    })
    const singlePromise = readRequestBody(single)
    single.emit('data', Buffer.from('{"hello":"one"}'))
    single.emit('end')
    expect(await singlePromise).toEqual({ hello: 'one' })

    const multi = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': '16'
    })
    const multiPromise = readRequestBody(multi)
    multi.emit('data', Buffer.from('{"hello":'))
    multi.emit('data', Buffer.from('"two"}'))
    multi.emit('end')
    expect(await multiPromise).toEqual({ hello: 'two' })

    const form = fakeIncomingMessage({ 'content-type': 'application/x-www-form-urlencoded' })
    const formPromise = readRequestBody(form)
    form.emit('data', Buffer.from('a=1&b=two'))
    form.emit('end')
    expect(await formPromise).toEqual({ a: '1', b: 'two' })

    const empty = fakeIncomingMessage({ 'content-type': 'application/json' })
    const emptyPromise = readRequestBody(empty)
    empty.emit('end')
    expect(await emptyPromise).toEqual({})
  })

  it('rejects oversized bodies and classifies truncated content-length closes', async () => {
    const big = fakeIncomingMessage({ 'content-type': 'application/json' })
    const bigPromise = readRequestBody(big)
    big.emit('data', Buffer.alloc(HOOK_REQUEST_MAX_BYTES + 1, 97))
    await expect(bigPromise).rejects.toThrow('payload too large')

    const truncated = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': '50'
    })
    const truncatedPromise = readRequestBody(truncated)
    truncated.emit('data', Buffer.from('{"partial":true'))
    truncated.emit('close')
    let caught: unknown
    try {
      await truncatedPromise
    } catch (error) {
      caught = error
    }
    expect(isHookRequestTruncatedError(caught)).toBe(true)
    const bigDeclared = fakeIncomingMessage({
      'content-type': 'application/json',
      'content-length': String(HOOK_REQUEST_MAX_BYTES)
    })
    const bigDeclaredPromise = readRequestBody(bigDeclared)
    bigDeclared.emit('data', Buffer.from('{"a":'))
    bigDeclared.emit('data', Buffer.from('1}'))
    bigDeclared.emit('close')
    let bigDeclaredError: unknown
    try {
      await bigDeclaredPromise
    } catch (error) {
      bigDeclaredError = error
    }
    expect(isHookRequestTruncatedError(bigDeclaredError)).toBe(true)
  })
})

describe('/hook-late', () => {
  it('accepts authenticated form reports with valid enums and ignores unknown values', async () => {
    const reports: LateHookReport[] = []
    server.setLateHookListener((report) => {
      reports.push(report)
    })
    const env = server.buildPtyEnv()
    const postLate = (body: string, token = env.ORCA_AGENT_HOOK_TOKEN) =>
      fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}/hook-late`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Connection: 'close',
          'X-Orca-Agent-Hook-Token': token
        },
        body
      })

    expect((await postLate('agent=claude&stage=input', 'wrong-token')).status).toBe(403)
    expect((await postLate('agent=claude&stage=input')).status).toBe(204)
    expect((await postLate('agent=unknown-agent&stage=input')).status).toBe(204)
    expect((await postLate('agent=claude&stage=unknown-stage')).status).toBe(204)
    expect(reports).toEqual([{ agent: 'claude', stage: 'input' }])
  })

  it('drops /hook-late for refused agents so they cannot consume the telemetry window', async () => {
    const reports: LateHookReport[] = []
    server.setLateHookListener((report) => {
      reports.push(report)
    })
    server.setStatusHooksEnabled(true, (agent) => agent === 'codex' || agent === 'openclaude')
    const env = server.buildPtyEnv()
    const postLate = (body: string) =>
      fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}/hook-late`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Connection: 'close',
          'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN
        },
        body
      })

    expect((await postLate('agent=claude&stage=input')).status).toBe(204)
    // Extra fields must not override source admission with another agent or pane identity.
    const spoofed = `agent=claude&stage=input&paneKey=tab:1&payload=${encodeURIComponent(
      JSON.stringify({ transcript_path: '/home/.openclaude/projects/p' })
    )}`
    expect((await postLate(spoofed)).status).toBe(204)
    expect((await postLate('agent=codex&stage=input')).status).toBe(204)
    expect(reports).toEqual([{ agent: 'codex', stage: 'input' }])
  })
})

describe('/hook/custom multi-step transitions', () => {
  it('tracks prompt, permission, and stop transitions under the custom agent ID', async () => {
    const latestFor = (paneKey: string) => server.getStatusSnapshotForPane(paneKey)[0]

    expect(
      (
        await postHookEvent(
          server,
          buildBody(
            {
              hook_event_name: 'UserPromptSubmit',
              session_id: 's1',
              prompt: 'hello custom claude'
            },
            { paneKey: PANE, hookEventName: 'UserPromptSubmit', agentProcess: '12345:100' }
          ),
          '/hook/custom/claude/my-claude'
        )
      ).status
    ).toBe(204)
    expect(latestFor(PANE)).toMatchObject({
      agentType: 'my-claude',
      state: 'working',
      prompt: 'hello custom claude'
    })

    expect(
      (
        await postHookEvent(
          server,
          buildBody(
            {
              hook_event_name: 'PermissionRequest',
              session_id: 's1',
              tool_name: 'Bash',
              tool_use_id: 'tool-1',
              tool_input: { command: 'ls' }
            },
            { paneKey: PANE, hookEventName: 'PermissionRequest', agentProcess: '12345:100' }
          ),
          '/hook/custom/claude/my-claude'
        )
      ).status
    ).toBe(204)
    expect(latestFor(PANE)).toMatchObject({
      agentType: 'my-claude',
      state: 'waiting',
      providerSession: { id: 's1' }
    })

    expect(
      (
        await postHookEvent(
          server,
          buildBody(
            { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'all done' },
            { paneKey: PANE, hookEventName: 'Stop', agentProcess: '12345:100' }
          ),
          '/hook/custom/claude/my-claude'
        )
      ).status
    ).toBe(204)
    expect(latestFor(PANE)).toMatchObject({
      agentType: 'my-claude',
      state: 'done',
      lastAssistantMessage: 'all done'
    })

    expect(
      (
        await postHookEvent(
          server,
          buildBody(
            { hook_event_name: 'agent_start', sessionId: 'p1', prompt: 'hello custom pi' },
            { paneKey: GOOD_PANE, tabId: 'tab-good', hookEventName: 'agent_start' }
          ),
          '/hook/custom/pi/my-pi'
        )
      ).status
    ).toBe(204)
    expect(latestFor(GOOD_PANE)).toMatchObject({
      agentType: 'my-pi',
      state: 'working',
      prompt: 'hello custom pi'
    })

    expect(
      (
        await postHookEvent(
          server,
          buildBody(
            { hook_event_name: 'agent_end', sessionId: 'p1', last_assistant_message: 'pi done' },
            { paneKey: GOOD_PANE, tabId: 'tab-good', hookEventName: 'agent_end' }
          ),
          '/hook/custom/pi/my-pi'
        )
      ).status
    ).toBe(204)
    expect(latestFor(GOOD_PANE)).toMatchObject({
      agentType: 'my-pi',
      state: 'done',
      prompt: 'hello custom pi'
    })
  })

  it('tracks multi-step /hook/custom/status transitions and preserves prompt across plain working updates', async () => {
    const env = server.buildPtyEnv()
    const postStatus = (body: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}/hook/custom/status/loop-cli`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Connection: 'close',
          'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN
        },
        body: JSON.stringify({ env: 'production', paneKey: PANE, tabId: 'tab-1', ...body })
      })
    const latest = () => server.getStatusSnapshotForPane(PANE)[0]

    expect((await postStatus({ status: 'working', prompt: 'build app' })).status).toBe(204)
    const first = latest()
    expect(first).toMatchObject({
      agentType: 'loop-cli',
      state: 'working',
      prompt: 'build app'
    })
    const startedAt = first?.turnStartedAt

    // Plain working during an active turn keeps prompt and turnStartedAt.
    expect((await postStatus({ status: 'working' })).status).toBe(204)
    expect(latest()).toMatchObject({
      agentType: 'loop-cli',
      state: 'working',
      prompt: 'build app',
      turnStartedAt: startedAt
    })

    // Waiting and resuming with plain working also keeps prompt and turnStartedAt.
    expect((await postStatus({ status: 'waiting', toolName: 'Bash' })).status).toBe(204)
    expect(latest()).toMatchObject({ agentType: 'loop-cli', state: 'waiting', prompt: 'build app' })

    expect((await postStatus({ status: 'working' })).status).toBe(204)
    expect(latest()).toMatchObject({
      agentType: 'loop-cli',
      state: 'working',
      prompt: 'build app',
      turnStartedAt: startedAt
    })

    // Done, error, and stopped all transition cleanly under loop-cli.
    expect((await postStatus({ status: 'done', message: 'finished' })).status).toBe(204)
    expect(latest()).toMatchObject({
      agentType: 'loop-cli',
      state: 'done',
      lastAssistantMessage: 'finished'
    })

    expect((await postStatus({ status: 'working' })).status).toBe(204)
    expect(latest()).toMatchObject({ agentType: 'loop-cli', state: 'working', prompt: '' })

    expect((await postStatus({ status: 'stopped' })).status).toBe(204)
    expect(latest()).toMatchObject({ agentType: 'loop-cli', state: 'done', interrupted: true })

    expect((await postStatus({ status: 'working', prompt: 'retry' })).status).toBe(204)
    expect((await postStatus({ status: 'error', message: 'boom' })).status).toBe(204)
    expect(latest()).toMatchObject({
      agentType: 'loop-cli',
      state: 'done',
      lastAssistantMessage: 'boom'
    })

    // Tool-bearing working after completion starts a fresh turn (clearing prior prompt) and accepts ses_ session IDs.
    expect(
      (await postStatus({ status: 'working', toolName: 'Bash', sessionId: 'ses_custom123' })).status
    ).toBe(204)
    expect(latest()).toMatchObject({
      agentType: 'loop-cli',
      state: 'working',
      prompt: '',
      toolName: 'Bash',
      providerSession: { id: 'ses_custom123' }
    })
  })

  async function liveOwnerProcess(): Promise<AgentProcessIdentity> {
    const observed = await readHostAgentProcess(process.pid)
    if (
      observed.verdict === 'live' &&
      (process.platform === 'darwin' ||
        process.platform === 'linux' ||
        process.platform === 'win32')
    ) {
      return { pid: process.pid, platform: process.platform, startTime: observed.startTime }
    }
    return { pid: 4242, platform: 'linux', startTime: '100' }
  }

  it('keeps accepting the same live process across restart onto a custom Claude route, while refusing another process', async () => {
    const userDataPath = join(root, 'orca')
    const owner = await liveOwnerProcess()
    const other: AgentProcessIdentity = {
      pid: owner.pid + 1,
      platform: owner.platform,
      startTime: 'other-start'
    }
    const bindOwnerProof = (target: AgentHookServer) => {
      target.setHookRootEvidenceReader(async ({ process: proc }) =>
        proc?.pid === owner.pid ? { verdict: 'root', binding: 'pty-1' } : { verdict: 'nested' }
      )
      target.setTerminalPaneLifecycle({
        ownsProcess: () => true,
        isStopping: () => false,
        isReversibleStop: () => false,
        isPlaced: () => true
      })
    }

    syncCustomCliProcessConfigs([
      {
        id: 'my-claude',
        name: 'My Claude',
        command: 'claude',
        args: [],
        hookPreset: 'claude-hooks'
      }
    ])
    try {
      bindOwnerProof(server)
      expect(
        (
          await postHookEvent(
            server,
            buildBody(
              { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'before update' },
              { agentProcess: JSON.stringify(owner) }
            ),
            '/hook/claude'
          )
        ).status
      ).toBe(204)
      expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        agentType: 'claude',
        state: 'working',
        prompt: 'before update'
      })
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)

      server.stop()
      server = new AgentHookServer()
      await server.start({ env: 'production', userDataPath })
      bindOwnerProof(server)
      expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        agentType: 'claude',
        state: 'working'
      })
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)

      expect(
        (
          await postHookEvent(
            server,
            buildBody(
              { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'after update' },
              { agentProcess: JSON.stringify(owner) }
            ),
            '/hook/custom/claude/my-claude'
          )
        ).status
      ).toBe(204)
      const accepted = server.getStatusSnapshotForPane(PANE)[0]
      expect(accepted).toMatchObject({
        agentType: 'my-claude',
        state: 'done',
        lastAssistantMessage: 'after update',
        providerSession: { id: 's1' }
      })
      expect(server.paneAgentIdentity(PANE)).toMatchObject({
        ended: false,
        sessionOwner: owner,
        status: { agentType: 'my-claude', providerSession: { id: 's1' } }
      })
      if (!accepted) {
        throw new Error('expected accepted custom Claude status')
      }
      expect(
        resumeRecordFromStatus({
          entry: { ...accepted, updatedAt: accepted.receivedAt },
          worktreeId: 'wt-1',
          capturedAt: accepted.receivedAt
        })
      ).toMatchObject({
        agent: 'claude',
        providerSession: { id: 's1' },
        launchConfig: { agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: 'my-claude' } }
      })

      // Another process with another name is still refused while the live owner is idle.
      expect(
        (
          await postHookEvent(
            server,
            buildBody(
              { hook_event_name: 'UserPromptSubmit', session_id: 's-nested', prompt: 'nested' },
              { agentProcess: JSON.stringify(other) }
            ),
            '/hook/custom/claude/other-claude'
          )
        ).status
      ).toBe(204)
      expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
        agentType: 'my-claude',
        state: 'done',
        lastAssistantMessage: 'after update'
      })
    } finally {
      syncCustomCliProcessConfigs([])
    }
  })

  it('keeps accepting the same live process mid-turn without restart onto a custom Claude route', async () => {
    const owner = await liveOwnerProcess()
    server.setHookRootEvidenceReader(async ({ process: proc }) =>
      proc?.pid === owner.pid ? { verdict: 'root', binding: 'pty-1' } : { verdict: 'nested' }
    )
    server.setTerminalPaneLifecycle({
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true
    })

    expect(
      (
        await postHookEvent(
          server,
          buildBody(
            { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'mid turn' },
            { agentProcess: JSON.stringify(owner) }
          ),
          '/hook/claude'
        )
      ).status
    ).toBe(204)
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      agentType: 'claude',
      state: 'working'
    })

    expect(
      (
        await postHookEvent(
          server,
          buildBody(
            { hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'finished' },
            { agentProcess: JSON.stringify(owner) }
          ),
          '/hook/custom/claude/my-claude'
        )
      ).status
    ).toBe(204)
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      agentType: 'my-claude',
      state: 'done',
      lastAssistantMessage: 'finished',
      providerSession: { id: 's1' }
    })
  })
})
