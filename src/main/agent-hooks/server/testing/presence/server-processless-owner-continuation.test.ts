import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayAgentHookServer } from '../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

describe('a process-less Claude pane owner continuing across sessions', () => {
  let server: AgentHookServer
  let userDataPath: string

  beforeEach(async () => {
    _internals.resetCachesForTests()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-processless-owner-continuation-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const postClaude = (payload: Record<string, unknown>) =>
    postHookEvent(server, buildBody(payload), '/hook/claude')
  const postCodex = (payload: Record<string, unknown>) =>
    postHookEvent(server, buildBody(payload), '/hook/codex')
  const postToRelay = async (
    relay: RelayAgentHookServer,
    route: '/hook/claude' | '/hook/codex',
    payload: Record<string, unknown>,
    extra?: { agentProcess?: string }
  ) => {
    const { port, token } = relay.getCoordinates()
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Connection: 'close',
        'X-Orca-Agent-Hook-Token': token
      },
      body: JSON.stringify(buildBody(payload, extra))
    })
    expect(response.status).toBe(204)
  }
  const row = () => server.getStatusSnapshotForPane(PANE)[0]

  async function startNestedCodex(sessionId: string, relay?: RelayAgentHookServer) {
    const payload = { hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: 'nested' }
    await (relay ? postToRelay(relay, '/hook/codex', payload) : postCodex(payload))
    expect(row()).toMatchObject({ agentType: 'codex', state: 'working' })
  }

  it('lets the pre-clear owner return after a nested Claude resumes the newer session', async () => {
    await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })
    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S1', tool_name: 'Bash' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S2' })
    await startNestedCodex('codex-1')

    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S1', tool_name: 'Read' })
    expect(row()).toMatchObject({ agentType: 'claude', providerSession: { id: 'S1' } })
  })

  it('accepts only a fresh prompt when the pre-clear owner returns for a text-only turn', async () => {
    const owner = { agentType: 'claude', providerSession: { id: 'S1' } }
    const prompt = (promptId: string) =>
      postClaude({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'S1',
        prompt_id: promptId,
        prompt: 'hi'
      })
    const old = '11111111-1111-4111-8111-111111111111'
    const fresh = '22222222-2222-4222-8222-222222222222'
    await prompt(old)
    await postClaude({ hook_event_name: 'Stop', session_id: 'S1', prompt_id: old })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await startNestedCodex('codex-1')

    await prompt(old)
    expect(row()).toMatchObject({ agentType: 'codex', state: 'working' })
    await prompt(fresh)
    expect(row()).toMatchObject({ ...owner, state: 'working' })
    await postClaude({ hook_event_name: 'Stop', session_id: 'S1', prompt_id: fresh })
    expect(row()).toMatchObject({ ...owner, state: 'done' })
    await prompt(old)
    expect(row()).toMatchObject({ ...owner, state: 'done' })
  })

  it('rejects a nested clear during Codex without blocking an owner clear lacking SessionEnd', async () => {
    await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S1' })
    await startNestedCodex('codex-1')
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'SB1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'SB2' })
    expect(row()).toMatchObject({ agentType: 'codex', state: 'working' })

    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    expect(row()).toMatchObject({ agentType: 'claude', providerSession: { id: 'S2' } })
  })

  it('ignores a late SessionEnd from a rejected clear when a resumed owner clears again', async () => {
    await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'SB1' })
    await startNestedCodex('codex-1')
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'SB2' })
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'SB1' })
    expect(row()).toMatchObject({ agentType: 'codex', state: 'working' })

    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S1', tool_name: 'Bash' })
    await postClaude({ hook_event_name: 'Stop', session_id: 'S1' })
    await startNestedCodex('codex-2')
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S3' })
    expect(row()).toMatchObject({ agentType: 'claude', providerSession: { id: 'S3' } })
  })

  it('uses the relay owner to preserve a resumed clear and discard an orphaned foreign end', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    const relay = new RelayAgentHookServer({
      endpointDir: join(userDataPath, 'relay'),
      forward: (envelope) => server.ingestRemote(JSON.parse(JSON.stringify(envelope)), connectionId)
    })
    const claude = (payload: Record<string, unknown>) => postToRelay(relay, '/hook/claude', payload)
    await relay.start()
    try {
      await claude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S1' })
      await claude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
      await claude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })
      await claude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'S1' })
      await claude({ hook_event_name: 'UserPromptSubmit', session_id: 'SB1', prompt: 'nested' })
      await claude({ hook_event_name: 'Stop', session_id: 'SB1' })
      await startNestedCodex('codex-1', relay)
      await claude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S3' })
      expect(row()).toMatchObject({ agentType: 'claude', providerSession: { id: 'S3' } })

      await claude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'SB2' })
      await claude({ hook_event_name: 'UserPromptSubmit', session_id: 'S3', prompt: 'owner' })
      await claude({ hook_event_name: 'Stop', session_id: 'S3' })
      await startNestedCodex('codex-2', relay)
      await claude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S4' })
      expect(row()).toMatchObject({ agentType: 'claude', providerSession: { id: 'S4' } })
    } finally {
      relay.stop()
    }
  })

  it('does not let a non-continuation Claude session claim ownership over S1', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })

    // A nested Claude starting a fresh session is not a /clear continuation.
    await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S-nested' })
    await postCodex({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'codex-1',
      prompt: 'nested codex'
    })
    expect(row()).toMatchObject({
      agentType: 'codex',
      state: 'working',
      providerSession: { id: 'codex-1' }
    })

    await postClaude({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'S-nested',
      prompt: 'nested claude'
    })
    expect(row()).toMatchObject({
      agentType: 'codex',
      state: 'working',
      providerSession: { id: 'codex-1' }
    })

    // PreToolUse avoids claudePromptTurnsByPaneKey retiring S1 for prompt/turn-end hooks after SessionStart(startup).
    await postClaude({
      hook_event_name: 'PreToolUse',
      session_id: 'S1',
      tool_name: 'Bash'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
  })

  it('fails closed when a remote envelope carries an invalid continuesFromSession', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        providerSession: { key: 'session_id', id: 'S1' },
        payload: { agentType: 'claude', state: 'working', prompt: 'first' }
      },
      connectionId
    )
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        hookEventName: 'SessionStart',
        continuesOwnerSession: true,
        continuesFromSession: '   ',
        providerSession: { key: 'session_id', id: 'SB2' },
        payload: { agentType: 'claude', state: 'done', prompt: '', sessionBoundary: true }
      },
      connectionId
    )
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'codex',
        hookEventName: 'UserPromptSubmit',
        providerSession: { key: 'session_id', id: 'codex-1' },
        payload: { agentType: 'codex', state: 'working', prompt: 'nested codex' }
      },
      connectionId
    )
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        hookEventName: 'PreToolUse',
        providerSession: { key: 'session_id', id: 'S1' },
        payload: { agentType: 'claude', state: 'working', prompt: '', toolName: 'Bash' }
      },
      connectionId
    )
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
  })

  it('keeps the desktop owner across a relay restart when a second Claude clears its chat', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    const startRelay = async () => {
      const instance = new RelayAgentHookServer({
        endpointDir: join(userDataPath, 'relay-clear-restart'),
        forward: (envelope) =>
          server.ingestRemote(JSON.parse(JSON.stringify(envelope)), connectionId)
      })
      await instance.start()
      return instance
    }

    let relay = await startRelay()
    try {
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'S1',
        prompt: 'first'
      })
      relay.stop()
      server.beginRemoteRelaySession(connectionId)
      relay = await startRelay()

      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'startup',
        session_id: 'SB1'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'clear',
        session_id: 'SB2'
      })
      await postToRelay(relay, '/hook/codex', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'codex-1',
        prompt: 'nested codex'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'PreToolUse',
        session_id: 'S1',
        tool_name: 'Bash'
      })
      expect(row()).toMatchObject({
        agentType: 'claude',
        state: 'working',
        providerSession: { id: 'S1' }
      })

      // Even though the restarted relay holds SB2 as its local owner, S1 clearing with SessionEnd still advances desktop S1 -> S2.
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionEnd',
        reason: 'clear',
        session_id: 'S1'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'clear',
        session_id: 'S2'
      })
      await postToRelay(relay, '/hook/codex', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'codex-2',
        prompt: 'second codex'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'S2',
        prompt: 'owner resumed after clear'
      })
      expect(row()).toMatchObject({
        agentType: 'claude',
        state: 'working',
        prompt: 'owner resumed after clear',
        providerSession: { id: 'S2' }
      })
    } finally {
      relay.stop()
    }
  })

  it('publishes sessionCleared through process-bearing relay admission only for live owner /clear', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    // Use a foreign non-win32 platform so replay presence checks stay unverifiable across Linux/macOS/Windows CI.
    const platform = process.platform === 'linux' ? 'darwin' : 'linux'
    const ownerProc = JSON.stringify({ pid: 4242, platform, startTime: '100' })
    const nestedProc = JSON.stringify({ pid: 9999, platform, startTime: '200' })

    const forwarded: Record<string, unknown>[] = []
    const published: { sessionId?: string; sessionCleared?: true }[] = []
    const detach = server.subscribeEnrichedStatus((event) => {
      if (event.paneKey === PANE) {
        published.push({
          sessionId: event.providerSession?.id,
          sessionCleared: event.sessionCleared
        })
      }
    })
    const relay = new RelayAgentHookServer({
      endpointDir: join(userDataPath, 'relay-process-clear'),
      forward: (envelope) => {
        const wire = JSON.parse(JSON.stringify(envelope))
        forwarded.push(wire)
        server.ingestRemote(wire, connectionId)
      }
    })
    await relay.start({ publishEndpoint: false })

    try {
      // Live process-bearing clear with no prior status row still emits sessionCleared.
      await postToRelay(
        relay,
        '/hook/claude',
        { hook_event_name: 'SessionStart', source: 'clear', session_id: 'S1' },
        { agentProcess: ownerProc }
      )
      expect(forwarded.at(-1)).toMatchObject({ continuesOwnerSession: true })
      expect(published.at(-1)).toEqual({ sessionId: 'S1', sessionCleared: true })
      expect(row()).not.toHaveProperty('sessionCleared')

      // Replay of the cached clear row must never forward continuesOwnerSession or clear again.
      const beforeReplay = published.length
      relay.replayCachedPayloadsForPanes()
      expect(forwarded.at(-1)).toMatchObject({ isReplay: true })
      expect(forwarded.at(-1)).not.toHaveProperty('continuesOwnerSession')
      expect(published.slice(beforeReplay).some((e) => e.sessionCleared === true)).toBe(false)

      // Same-process fork, startup, and /resume do not clear.
      for (const source of ['fork', 'startup'] as const) {
        await postToRelay(
          relay,
          '/hook/claude',
          { hook_event_name: 'SessionStart', source, session_id: `S-${source}` },
          { agentProcess: ownerProc }
        )
        expect(forwarded.at(-1)).not.toHaveProperty('continuesOwnerSession')
        expect(published.at(-1)).toEqual({ sessionId: `S-${source}`, sessionCleared: undefined })
      }

      await postToRelay(
        relay,
        '/hook/claude',
        { hook_event_name: 'SessionEnd', reason: 'resume', session_id: 'S-startup' },
        { agentProcess: ownerProc }
      )
      await postToRelay(
        relay,
        '/hook/claude',
        { hook_event_name: 'SessionStart', source: 'resume', session_id: 'S-resumed' },
        { agentProcess: ownerProc }
      )
      expect(forwarded.at(-1)).not.toHaveProperty('continuesOwnerSession')
      expect(published.at(-1)).toEqual({ sessionId: 'S-resumed', sessionCleared: undefined })

      // Nested senders (different process or process-less) clearing must not clear the pane owner.
      const beforeNested = published.length
      await postToRelay(
        relay,
        '/hook/claude',
        { hook_event_name: 'SessionStart', source: 'clear', session_id: 'S-nested-proc' },
        { agentProcess: nestedProc }
      )
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'clear',
        session_id: 'S-nested-procless'
      })
      expect(published.slice(beforeNested).some((e) => e.sessionCleared === true)).toBe(false)

      // Live owner /clear after an existing row still emits sessionCleared.
      await postToRelay(
        relay,
        '/hook/claude',
        { hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' },
        { agentProcess: ownerProc }
      )
      expect(forwarded.at(-1)).toMatchObject({ continuesOwnerSession: true })
      expect(published.at(-1)).toEqual({ sessionId: 'S2', sessionCleared: true })
      expect(row()).not.toHaveProperty('sessionCleared')
    } finally {
      detach()
      relay.stop()
    }
  })

  it('publishes sessionCleared when an admitted live Claude /clear retains an OSC blocked row and facet', async () => {
    const published: {
      state?: string
      hookEventName?: string
      sessionId?: string
      sessionCleared?: true
    }[] = []
    const detach = server.subscribeEnrichedStatus((event) => {
      if (event.paneKey === PANE) {
        published.push({
          state: event.payload.state,
          hookEventName: event.hookEventName,
          sessionId: event.providerSession?.id,
          sessionCleared: event.sessionCleared
        })
      }
    })

    try {
      await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'S1' })
      ingestProgramStatusOsc(server, '\x1b]7501;state=blocked:kind=auth:app=claude-code\x07')
      expect(row()).toMatchObject({
        agentType: 'claude',
        state: 'blocked',
        programStatus: { state: 'blocked', kind: 'auth' }
      })

      await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
      expect(published.at(-1)).toEqual({
        state: 'blocked',
        hookEventName: undefined,
        sessionId: 'S2',
        sessionCleared: true
      })
      expect(row()).toMatchObject({
        agentType: 'claude',
        state: 'blocked',
        providerSession: { id: 'S2' },
        programStatus: { state: 'blocked', kind: 'auth' }
      })
      expect(row()).not.toHaveProperty('sessionCleared')
    } finally {
      detach()
    }
  })
})
