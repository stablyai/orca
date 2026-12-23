import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayAgentHookServer } from '../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import { sanitizeHydratedEntry } from '../../server-persistence-validation'
import { buildAgentStatusWindowPush } from '../../../window/agent-status-window-push'
import { resolveAgentStatusIdentity } from '../../../../../shared/agent-status/identity/agent-status-identity'
import { buildBody, GOOD_PANE, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

describe('a process-less Claude pane owner returning to an earlier owned session', () => {
  let server: AgentHookServer
  let userDataPath: string

  beforeEach(async () => {
    _internals.resetCachesForTests()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-processless-owner-return-'))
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
    payload: Record<string, unknown>
  ) => {
    const { port, token } = relay.getCoordinates()
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Connection: 'close',
        'X-Orca-Agent-Hook-Token': token
      },
      body: JSON.stringify(buildBody(payload))
    })
    expect(response.status).toBe(204)
  }
  const row = (paneKey = PANE) => server.getStatusSnapshotForPane(paneKey)[0]

  it('returns to Claude S1 after /clear, /resume back to S1, and a nested Codex turn (without SessionEnd)', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })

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
      session_id: 'S1',
      prompt: 'back to S1'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'back to S1',
      providerSession: { id: 'S1' }
    })
  })

  it('returns to Claude S1 after /clear and /resume with SessionEnd hooks', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'S1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'other', session_id: 'S2' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })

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
      session_id: 'S1',
      prompt: 'back after SessionEnd'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'back after SessionEnd',
      providerSession: { id: 'S1' }
    })
  })

  it('returns to Claude S1 after /clear, quit, claude --resume S1, and a nested Codex turn', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'S1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({
      hook_event_name: 'SessionEnd',
      reason: 'prompt_input_exit',
      session_id: 'S2'
    })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })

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
      session_id: 'S1',
      prompt: 'resumed after quit'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'resumed after quit',
      providerSession: { id: 'S1' }
    })
  })

  it('returns to Claude S1 after /clear, Claude killed mid-turn, claude --resume S1, and nested Codex', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S2', prompt: 'in S2' })
    // Claude is killed here without emitting Stop or SessionEnd, then user launches `claude --resume S1`.
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })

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
      session_id: 'S1',
      prompt: 'resumed after kill'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'resumed after kill',
      providerSession: { id: 'S1' }
    })
  })

  it('returns to Claude S1 after /clear, /resume back, nested claude --resume S2, and nested Codex', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })
    await postClaude({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'S1',
      prompt: 'outer work'
    })
    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S1', tool_name: 'Bash' })
    // A nested `claude --resume S2` runs inside S1, followed by a nested Codex turn.
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S2' })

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

    // An unrelated nested Claude session must still stay suppressed while Codex is working.
    await postClaude({
      hook_event_name: 'PreToolUse',
      session_id: 'S-foreign',
      tool_name: 'Bash'
    })
    expect(row()).toMatchObject({
      agentType: 'codex',
      state: 'working',
      providerSession: { id: 'codex-1' }
    })

    // Control returns to S1 (PostToolUse ends the Bash tool, then Stop follows).
    const emitted: { agentType?: string; ownerSession?: string }[] = []
    server.setListener((event) => {
      if (!event.isReplay) {
        emitted.push({
          agentType: event.payload.agentType,
          ownerSession: event.agentPresence?.session
        })
      }
    })
    await postClaude({ hook_event_name: 'PostToolUse', session_id: 'S1', tool_name: 'Bash' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
    expect(emitted.at(-1)).toEqual({ agentType: 'claude', ownerSession: 'S1' })
    await postClaude({ hook_event_name: 'Stop', session_id: 'S1' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'done',
      providerSession: { id: 'S1' }
    })
  })

  it('tracks a follow-up /clear from resumed S1 to S3 and keeps both S3 and S1 owned', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'S1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S3' })

    await postCodex({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'codex-1',
      prompt: 'nested codex'
    })
    await postClaude({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'S3',
      prompt: 'in S3'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'in S3',
      providerSession: { id: 'S3' }
    })
  })

  it('preserves prior owner sessions over a relay across /clear and /resume back to S1', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    const relay = new RelayAgentHookServer({
      endpointDir: join(userDataPath, 'relay-resume-return'),
      forward: (envelope) => server.ingestRemote(JSON.parse(JSON.stringify(envelope)), connectionId)
    })
    await relay.start()
    try {
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'S1',
        prompt: 'first'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'clear',
        session_id: 'S2'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'resume',
        session_id: 'S1'
      })
      await postToRelay(relay, '/hook/codex', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'codex-1',
        prompt: 'nested codex'
      })
      expect(row()).toMatchObject({
        agentType: 'codex',
        state: 'working',
        providerSession: { id: 'codex-1' }
      })

      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'S1',
        prompt: 'relayed return to S1'
      })
      expect(row()).toMatchObject({
        agentType: 'claude',
        state: 'working',
        prompt: 'relayed return to S1',
        providerSession: { id: 'S1' }
      })
    } finally {
      relay.stop()
    }
  })

  it('ignores a late SubagentStop from retired S1 while Codex is working, locally and over a relay', async () => {
    const emittedLocal: { agentType?: string; ownerSession?: string }[] = []
    server.setListener((event) => {
      if (!event.isReplay) {
        emittedLocal.push({
          agentType: event.payload.agentType,
          ownerSession: event.agentPresence?.session
        })
      }
    })
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({
      hook_event_name: 'SubagentStart',
      session_id: 'S1',
      agent_id: 'sub-1',
      agent_type: 'Explore'
    })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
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
      hook_event_name: 'SubagentStop',
      session_id: 'S1',
      agent_id: 'sub-1',
      agent_type: 'Explore'
    })
    expect(row()).toMatchObject({
      agentType: 'codex',
      state: 'working',
      providerSession: { id: 'codex-1' }
    })
    expect(emittedLocal.at(-1)).toEqual({ agentType: 'codex', ownerSession: 'S2' })

    // Outer main-session PostToolUse from S1 still returns to Claude S1.
    await postClaude({ hook_event_name: 'PostToolUse', session_id: 'S1', tool_name: 'Bash' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
    expect(emittedLocal.at(-1)).toEqual({ agentType: 'claude', ownerSession: 'S1' })

    // Relay path enforces the exact same child-event suppression.
    const connectionId = 'wsl:Ubuntu'
    server.stop()
    _internals.resetCachesForTests()
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    server.beginRemoteRelaySession(connectionId)
    const relay = new RelayAgentHookServer({
      endpointDir: join(userDataPath, 'relay-late-subagent'),
      forward: (envelope) => server.ingestRemote(JSON.parse(JSON.stringify(envelope)), connectionId)
    })
    await relay.start()
    try {
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'S1',
        prompt: 'first'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SubagentStart',
        session_id: 'S1',
        agent_id: 'sub-1',
        agent_type: 'Explore'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'clear',
        session_id: 'S2'
      })
      await postToRelay(relay, '/hook/codex', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'codex-1',
        prompt: 'nested codex'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SubagentStop',
        session_id: 'S1',
        agent_id: 'sub-1',
        agent_type: 'Explore'
      })
      expect(row()).toMatchObject({
        agentType: 'codex',
        state: 'working',
        providerSession: { id: 'codex-1' }
      })
    } finally {
      relay.stop()
    }
  })

  it('strips untrusted remote priorSessions on an empty pane while preserving locally verified persistence', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    for (const [paneKey, isReplay, codexId] of [
      [PANE, false, 'codex-1'],
      [GOOD_PANE, true, 'codex-2']
    ] as const) {
      server.ingestRemote(
        {
          paneKey,
          source: 'claude',
          ...(isReplay ? { isReplay: true } : {}),
          hookEventName: 'UserPromptSubmit',
          providerSession: { key: 'session_id', id: 'S2' },
          agentPresence: { agent: 'claude', session: 'S2', priorSessions: ['S-foreign'] },
          payload: { agentType: 'claude', state: 'done', prompt: 'claimed' }
        },
        connectionId
      )
      server.ingestRemote(
        {
          paneKey,
          source: 'codex',
          hookEventName: 'UserPromptSubmit',
          providerSession: { key: 'session_id', id: codexId },
          payload: { agentType: 'codex', state: 'working', prompt: 'nested codex' }
        },
        connectionId
      )
      expect(row(paneKey)).toMatchObject({
        agentType: 'codex',
        state: 'working',
        providerSession: { id: codexId }
      })
      server.ingestRemote(
        {
          paneKey,
          source: 'claude',
          hookEventName: 'PreToolUse',
          providerSession: { key: 'session_id', id: 'S-foreign' },
          payload: { agentType: 'claude', state: 'working', prompt: '', toolName: 'Bash' }
        },
        connectionId
      )
      expect(row(paneKey)).toMatchObject({
        agentType: 'codex',
        state: 'working',
        providerSession: { id: codexId }
      })
    }

    // Locally saved status entries retain desktop-verified priorSessions across hydration.
    const hydrated = sanitizeHydratedEntry(PANE, {
      paneKey: PANE,
      source: 'claude',
      connectionId: null,
      receivedAt: Date.now(),
      stateStartedAt: Date.now(),
      providerSession: { key: 'session_id', id: 'S2' },
      agentPresence: { agent: 'claude', session: 'S2', priorSessions: ['S1'] },
      payload: { agentType: 'claude', state: 'done', prompt: '' }
    })
    expect(hydrated?.agentPresence).toEqual({
      agent: 'claude',
      session: 'S2',
      priorSessions: ['S1']
    })
  })

  it('rotates paneOwner back to S1 when a restarted relay sends an unproved fallback process over working Codex', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    const fallbackProcess = { pid: 4242, platform: 'linux' as const, startTime: '1704067200123' }
    const pushed: ReturnType<typeof buildAgentStatusWindowPush>[] = []
    server.setListener((event) => {
      if (!event.isReplay) {
        pushed.push(buildAgentStatusWindowPush(event, null))
      }
    })

    // Desktop learns S1 -> /clear S2 -> /resume S1 -> nested S2 -> Codex working.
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
        continuesFromSession: 'S1',
        providerSession: { key: 'session_id', id: 'S2' },
        payload: { agentType: 'claude', state: 'done', prompt: '', sessionBoundary: true }
      },
      connectionId
    )
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        hookEventName: 'SessionStart',
        providerSession: { key: 'session_id', id: 'S1' },
        payload: { agentType: 'claude', state: 'done', prompt: '', sessionBoundary: true }
      },
      connectionId
    )
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        hookEventName: 'SessionStart',
        providerSession: { key: 'session_id', id: 'S2' },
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
    expect(row()).toMatchObject({
      agentType: 'codex',
      state: 'working',
      providerSession: { id: 'codex-1' }
    })

    // Relay restarts and forwards S1's PostToolUse with an unproved fallback process.
    server.beginRemoteRelaySession(connectionId)
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        hookEventName: 'PostToolUse',
        providerSession: { key: 'session_id', id: 'S1' },
        agentPresence: {
          agent: 'claude',
          process: fallbackProcess,
          session: 'S1',
          fallback: true
        },
        payload: { agentType: 'claude', state: 'working', prompt: '', toolName: 'Bash' }
      },
      connectionId
    )
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
    // Unproved fallback process must not become a verifiable owner process.
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)

    // Window push carries rotated paneOwner=S1 so renderer identity accepts PostToolUse(S1) over Codex.
    const pushEvent = pushed.at(-1)?.statusEvent
    expect(pushEvent?.paneOwner).toEqual({ agent: 'claude', session: 'S1' })
    const receivedAt = typeof pushEvent?.receivedAt === 'number' ? pushEvent.receivedAt : Date.now()
    expect(
      resolveAgentStatusIdentity({
        existing: {
          agentType: 'codex',
          state: 'working',
          updatedAt: receivedAt,
          agentPresence: { agent: 'claude', session: 'S1' }
        },
        incoming: 'claude',
        incomingSession: 'S1',
        now: receivedAt
      }).inheritedFromActivePane
    ).toBe(false)

    // Follow-up S1 prompt also carries paneOwner=S1 and stays on Claude.
    server.ingestRemote(
      {
        paneKey: PANE,
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        providerSession: { key: 'session_id', id: 'S1' },
        agentPresence: {
          agent: 'claude',
          process: fallbackProcess,
          session: 'S1',
          fallback: true
        },
        payload: { agentType: 'claude', state: 'working', prompt: 'next prompt in S1' }
      },
      connectionId
    )
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'next prompt in S1',
      providerSession: { id: 'S1' }
    })
    expect(pushed.at(-1)?.statusEvent.paneOwner).toEqual({ agent: 'claude', session: 'S1' })
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
  })
})
