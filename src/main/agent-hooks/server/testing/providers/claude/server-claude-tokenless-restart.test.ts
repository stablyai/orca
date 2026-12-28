import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const MANUAL_SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const MANUAL_TRANSCRIPT = '/tmp/claude-projects/manual.jsonl'
const AGENT_PROCESS = JSON.stringify({
  pid: 5150,
  platform: process.platform,
  startTime: 'birth-5150'
})

describe('tokenless Claude hooks across restarts and launch-token fences', () => {
  let root: string
  let server: AgentHookServer

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-tokenless-claude-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: join(root, 'orca') })
  })

  afterEach(() => {
    server.stop()
    rmSync(root, { recursive: true, force: true })
  })

  async function establishTokenFence(launchToken = 'launch-token-1'): Promise<void> {
    server.retirePaneAuthority(PANE)
    const response = await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'SessionStart', sessionID: 'old-opencode-session' },
        { launchToken }
      ),
      '/hook/opencode'
    )
    expect(response.status).toBe(204)
  }

  it('keeps stale mismatched-token and unrooted tokenless hooks suppressed behind the fence', async () => {
    server.setHookRootEvidenceReader(async () => ({ verdict: 'unknown' }))
    await establishTokenFence('fresh-token')

    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'SessionStart',
          source: 'startup',
          session_id: 'detached-session',
          transcript_path: MANUAL_TRANSCRIPT
        },
        { agentProcess: AGENT_PROCESS }
      )
    )
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'stale token prompt',
          session_id: 'stale-session'
        },
        { launchToken: 'stale-token' }
      )
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        agentType: 'opencode',
        providerSession: expect.objectContaining({ id: 'old-opencode-session' })
      })
    ])
  })

  it('adopts a remote rooted tokenless Claude session while rejecting unrooted remote hooks', () => {
    const conn = 'user@box'
    server.beginRemoteRelaySession(conn)
    const issueRoot = server.relayPaneRootIssuer(conn)
    const paneRoot = issueRoot(PANE, 'inc-remote-1', () => true)
    expect(paneRoot).toBeDefined()

    server.retirePaneAuthority(PANE)
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        launchToken: 'remote-launch-1',
        source: 'opencode',
        hookEventName: 'SessionStart',
        providerSession: { key: 'session_id', id: 'old-remote-session' },
        payload: { state: 'done', prompt: '', agentType: 'opencode', sessionBoundary: true }
      },
      conn
    )

    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName: 'SessionStart',
        agentPresence: {
          agent: 'claude',
          process: { pid: 6100, platform: 'linux', startTime: 'birth-6100' }
        },
        providerSession: { key: 'session_id', id: 'unrooted-remote-session' },
        payload: { state: 'done', prompt: '', agentType: 'claude', sessionBoundary: true }
      },
      conn
    )
    // Relays strip a process they could not prove, so a process-less SessionStart is not rootless-host proof.
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName: 'SessionStart',
        agentPresence: { agent: 'claude' },
        providerSession: { key: 'session_id', id: 'stripped-remote-session' },
        payload: { state: 'done', prompt: '', agentType: 'claude', sessionBoundary: true }
      },
      conn
    )
    expect(server.getStatusSnapshot()[0]?.providerSession?.id).toBe('old-remote-session')

    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName: 'Stop',
        agentPresence: {
          agent: 'claude',
          process: { pid: 6101, platform: 'linux', startTime: 'birth-6101' },
          paneRoot
        },
        providerSession: {
          key: 'session_id',
          id: MANUAL_SESSION,
          transcriptPath: MANUAL_TRANSCRIPT
        },
        payload: { state: 'done', prompt: '', agentType: 'claude' }
      },
      conn
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        connectionId: conn,
        agentType: 'claude',
        providerSession: expect.objectContaining({
          key: 'session_id',
          id: MANUAL_SESSION,
          transcriptPath: MANUAL_TRANSCRIPT
        })
      })
    ])
  })

  it('retires a stopped teammate after restart while a different teammate is still running', async () => {
    const hook = async (hook_event_name: string, fields: Record<string, unknown>) => {
      const body = buildBody({ session_id: MANUAL_SESSION, hook_event_name, ...fields })
      expect((await postHookEvent(server, body)).status).toBe(204)
    }
    const spawn = async (name: string, description: string) => {
      const agent_id = `a${name}-0123456789abcdef`
      await hook('SubagentStart', { agent_id, agent_type: name })
      await hook('PostToolUse', {
        tool_name: 'Agent',
        tool_input: { name, description },
        tool_response: { status: 'teammate_spawned', agent_id, name }
      })
      return agent_id
    }
    const roster = () => server.getStatusSnapshotForPane(PANE)[0]?.subagents
    await hook('UserPromptSubmit', { prompt: 'Review the changes' })
    const stopped = await spawn('alpha', 'Read the logs')
    const idle = await spawn('beta', 'Review the docs')
    server.stop()
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: join(root, 'orca') })
    expect(roster()).toHaveLength(2)
    const working = await spawn('gamma', 'Run tests')
    await hook('SubagentStop', { agent_id: stopped })
    await hook('TeammateIdle', { teammate_name: 'alpha' })
    await hook('TeammateIdle', { teammate_name: 'beta' })
    await hook('Stop', {
      background_tasks: [
        { type: 'teammate', id: 't1', status: 'running', description: 'Review the docs' },
        { type: 'teammate', id: 't2', status: 'running', description: 'Run tests' }
      ]
    })
    expect(roster()).toMatchObject([
      { id: idle, state: 'idle' },
      { id: working, state: 'working' }
    ])
  })
})
