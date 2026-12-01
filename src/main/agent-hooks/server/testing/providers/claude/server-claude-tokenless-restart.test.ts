import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const MANUAL_SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const MANUAL_TRANSCRIPT = '/tmp/claude-projects/manual.jsonl'
const AGENT_PROCESS = JSON.stringify({
  pid: 5150,
  platform: process.platform,
  startTime: 'birth-5150'
})

describe('tokenless Claude adoption across launch-token fences', () => {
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

  it('adopts a root-proven manual Claude session even after OSC 7501 wrote a sessionless row', async () => {
    server.setHookRootEvidenceReader(async () => ({ verdict: 'root', binding: 'inc-1' }))
    await establishTokenFence()

    ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=claude-code\x07')
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        agentType: 'claude',
        state: 'done',
        sessionBoundary: true
      })
    ])
    expect(server.getStatusSnapshot()[0]?.providerSession).toBeUndefined()

    const stop = await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'Stop',
          session_id: MANUAL_SESSION,
          transcript_path: MANUAL_TRANSCRIPT
        },
        { agentProcess: AGENT_PROCESS }
      )
    )
    expect(stop.status).toBe(204)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        agentType: 'claude',
        providerSession: expect.objectContaining({
          key: 'session_id',
          id: MANUAL_SESSION,
          transcriptPath: MANUAL_TRANSCRIPT
        })
      })
    ])
  })

  it('adopts a tokenless SessionStart on hosts without process-root binding (e.g. Windows)', async () => {
    await establishTokenFence()

    const start = await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'SessionStart',
        source: 'startup',
        session_id: MANUAL_SESSION,
        transcript_path: MANUAL_TRANSCRIPT
      })
    )
    expect(start.status).toBe(204)

    const prompt = await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hello manual claude',
        session_id: MANUAL_SESSION,
        transcript_path: MANUAL_TRANSCRIPT
      })
    )
    expect(prompt.status).toBe(204)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        agentType: 'claude',
        state: 'working',
        prompt: 'hello manual claude',
        providerSession: expect.objectContaining({
          key: 'session_id',
          id: MANUAL_SESSION,
          transcriptPath: MANUAL_TRANSCRIPT
        })
      })
    ])
  })

  it('lifts a restart token fence when foreground process detection proves a new run', async () => {
    server.setHookRootEvidenceReader(async () => ({ verdict: 'unknown' }))
    await establishTokenFence()

    server.ingestTerminalStatus({
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      connectionId: null,
      origin: 'process',
      payload: { state: 'working', prompt: '', agentType: 'claude' }
    })

    const stop = await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'Stop',
        session_id: MANUAL_SESSION,
        transcript_path: MANUAL_TRANSCRIPT
      })
    )
    expect(stop.status).toBe(204)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        agentType: 'claude',
        state: 'done',
        providerSession: expect.objectContaining({
          key: 'session_id',
          id: MANUAL_SESSION,
          transcriptPath: MANUAL_TRANSCRIPT
        })
      })
    ])
  })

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

  it('does not let a removed worktree bypass a retained foreign-owner fence', async () => {
    server.setHookRootEvidenceReader(async () => ({ verdict: 'root', binding: 'inc-1' }))
    const REMOVED = 'repo::/removed'
    const KEPT = 'repo::/kept'

    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: KEPT,
        launchToken: 'foreign-token',
        payload: { state: 'working', prompt: 'remote', agentType: 'codex' }
      },
      'user@box'
    )
    server.ingestTerminalStatus({
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: REMOVED,
      connectionId: null,
      payload: { state: 'working', prompt: 'local', agentType: 'claude' }
    })
    server.dropStatusEntriesForRemovedWorktree(REMOVED, 'local')
    expect(server.getStatusSnapshot()).toHaveLength(0)

    server.ingestTerminalStatus({
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: REMOVED,
      connectionId: null,
      origin: 'process',
      payload: { state: 'working', prompt: '', agentType: 'claude' }
    })
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'SessionStart',
          source: 'startup',
          session_id: MANUAL_SESSION,
          transcript_path: MANUAL_TRANSCRIPT
        },
        { worktreeId: REMOVED, agentProcess: AGENT_PROCESS }
      )
    )

    expect(server.getStatusSnapshot()).toHaveLength(0)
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
})
