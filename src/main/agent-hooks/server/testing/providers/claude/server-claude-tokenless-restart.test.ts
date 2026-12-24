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

  it('adopts a tokenless SessionStart on hosts without process-root binding', async () => {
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

  it('adopts only a SessionStart when the host could not read the evidence for its process', async () => {
    server.setHookRootEvidenceReader(async () => ({ verdict: 'unattached', unavailable: true }))
    await establishTokenFence()
    const post = (hook_event_name: string) =>
      postHookEvent(
        server,
        buildBody(
          {
            hook_event_name,
            source: 'startup',
            session_id: MANUAL_SESSION,
            transcript_path: MANUAL_TRANSCRIPT
          },
          { agentProcess: AGENT_PROCESS }
        )
      )

    await post('UserPromptSubmit')
    expect(server.getStatusSnapshot()[0]?.providerSession?.id).toBe('old-opencode-session')

    await post('SessionStart')
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      agentType: 'claude',
      providerSession: { id: MANUAL_SESSION }
    })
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

  it('does not let non-Claude tokenless hooks lift a restart launch-token fence', async () => {
    await establishTokenFence('fresh-token')

    const rogueOpenCode = await postHookEvent(
      server,
      buildBody({ hook_event_name: 'SessionStart', sessionID: 'rogue-opencode-session' }),
      '/hook/opencode'
    )
    expect(rogueOpenCode.status).toBe(204)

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

    const conn = 'user@box'
    server.beginRemoteRelaySession(conn)
    const paneRoot = server.relayPaneRootIssuer(conn)(PANE, 'inc-remote-non-claude', () => true)
    expect(paneRoot).toBeDefined()
    server.retirePaneAuthority(PANE)
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        launchToken: 'remote-launch-non-claude',
        source: 'opencode',
        hookEventName: 'SessionStart',
        providerSession: { key: 'session_id', id: 'fenced-remote-opencode' },
        payload: { state: 'done', prompt: '', agentType: 'opencode', sessionBoundary: true }
      },
      conn
    )

    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'codex',
        hookEventName: 'SessionStart',
        agentPresence: {
          agent: 'codex',
          process: { pid: 6200, platform: 'linux', startTime: 'birth-6200' },
          paneRoot
        },
        providerSession: { key: 'session_id', id: 'rogue-remote-codex' },
        payload: { state: 'done', prompt: '', agentType: 'codex', sessionBoundary: true }
      },
      conn
    )
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        launchToken: 'stale-remote-token',
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        providerSession: { key: 'session_id', id: 'stale-remote-claude' },
        payload: { state: 'working', prompt: 'stale prompt', agentType: 'claude' }
      },
      conn
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        connectionId: conn,
        agentType: 'opencode',
        providerSession: expect.objectContaining({ id: 'fenced-remote-opencode' })
      })
    ])
  })

  it('keeps the restart fence when a tokenless Claude hook is rejected by remote compact or status admission', async () => {
    const conn = 'user@box'
    server.beginRemoteRelaySession(conn)
    const paneRoot = server.relayPaneRootIssuer(conn)(PANE, 'inc-remote-reject', () => true)
    expect(paneRoot).toBeDefined()

    server.retirePaneAuthority(PANE)
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        launchToken: 'remote-launch-2',
        source: 'opencode',
        hookEventName: 'SessionStart',
        providerSession: { key: 'session_id', id: 'fenced-remote-session' },
        payload: { state: 'done', prompt: '', agentType: 'opencode', sessionBoundary: true }
      },
      conn
    )

    // Rejected by remote PreCompact and PostCompact admission checks after disposition.
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName: 'PreCompact',
        compactTrigger: 'manual',
        agentPresence: {
          agent: 'claude',
          process: { pid: 6301, platform: 'linux', startTime: 'birth-6301' },
          paneRoot
        },
        providerSession: { key: 'session_id', id: MANUAL_SESSION },
        payload: { state: 'working', prompt: '', agentType: 'claude' }
      },
      conn
    )
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName: 'PostCompact',
        compactTrigger: 'manual',
        agentPresence: {
          agent: 'claude',
          process: { pid: 6301, platform: 'linux', startTime: 'birth-6301' },
          paneRoot
        },
        providerSession: { key: 'session_id', id: MANUAL_SESSION },
        payload: { state: 'done', prompt: '', agentType: 'claude', sessionBoundary: true }
      },
      conn
    )
    // Ended processes (SessionEnd) are suppressed before lifting the fence.
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName: 'SessionEnd',
        agentPresence: {
          agent: 'claude',
          process: { pid: 6302, platform: 'linux', startTime: 'birth-6302' },
          ended: true,
          paneRoot
        },
        providerSession: { key: 'session_id', id: MANUAL_SESSION },
        payload: { state: 'done', prompt: '', agentType: 'claude' }
      },
      conn
    )

    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        launchToken: 'stale-remote-token',
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        providerSession: { key: 'session_id', id: 'stale-after-reject' },
        payload: { state: 'working', prompt: 'should stay fenced', agentType: 'claude' }
      },
      conn
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        connectionId: conn,
        agentType: 'opencode',
        providerSession: expect.objectContaining({ id: 'fenced-remote-session' })
      })
    ])

    // Live tokenless Claude SessionStart rejected by applyNormalizedStatus (stopping pane) keeps the fence.
    let stopping = true
    server.setTerminalPaneLifecycle({
      ownsProcess: () => true,
      isStopping: () => stopping,
      isReversibleStop: () => false,
      isPlaced: () => true,
      agentExited: () => {}
    })
    await establishTokenFence('local-stopping-token')

    await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'SessionStart',
        source: 'startup',
        session_id: MANUAL_SESSION,
        transcript_path: MANUAL_TRANSCRIPT
      })
    )
    stopping = false
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'stale after stopping rejection',
          session_id: 'stale-local-session'
        },
        { launchToken: 'stale-local-token' }
      )
    )

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        agentType: 'opencode',
        providerSession: expect.objectContaining({ id: 'old-opencode-session' })
      })
    ])

    // Local rooted SessionEnd must also keep the fence intact.
    server.setHookRootEvidenceReader(async () => ({ verdict: 'root', binding: 'inc-local-reject' }))
    await establishTokenFence('local-launch-2')

    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'SessionEnd',
          reason: 'prompt_input_exit',
          session_id: MANUAL_SESSION,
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
          prompt: 'stale local prompt',
          session_id: 'stale-local-session'
        },
        { launchToken: 'stale-local-token' }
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
})
