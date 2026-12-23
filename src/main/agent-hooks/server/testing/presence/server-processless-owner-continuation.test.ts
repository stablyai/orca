import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayAgentHookServer } from '../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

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
  const row = () => server.getStatusSnapshotForPane(PANE)[0]

  it('accepts Claude S2 after /clear and a nested Codex turn without a recorded process', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })

    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'done',
      sessionBoundary: true,
      providerSession: { id: 'S2' }
    })

    await postCodex({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'codex-1',
      prompt: 'nested codex'
    })
    await postCodex({
      hook_event_name: 'PreToolUse',
      session_id: 'codex-1',
      tool_name: 'Bash'
    })
    expect(row()).toMatchObject({
      agentType: 'codex',
      state: 'working',
      providerSession: { id: 'codex-1' }
    })

    await postClaude({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'S2',
      prompt: 'back to claude'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'back to claude',
      providerSession: { id: 'S2' }
    })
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

  it('adopts a relayed process-less Claude /clear continuation on the desktop', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    const relay = new RelayAgentHookServer({
      endpointDir: join(userDataPath, 'relay'),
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
        session_id: 'S2',
        prompt: 'back to claude'
      })
      expect(row()).toMatchObject({
        agentType: 'claude',
        state: 'working',
        prompt: 'back to claude',
        providerSession: { id: 'S2' }
      })
    } finally {
      relay.stop()
    }
  })

  it('keeps the desktop owner across a relay restart when a nested Claude posts startup', async () => {
    const connectionId = 'wsl:Ubuntu'
    server.beginRemoteRelaySession(connectionId)
    const startRelay = async () => {
      const instance = new RelayAgentHookServer({
        endpointDir: join(userDataPath, 'relay-restart'),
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

      // Restarted relay has no prior owner row, so a nested Claude startup must not replace desktop S1.
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'SessionStart',
        source: 'startup',
        session_id: 'S-nested'
      })
      await postToRelay(relay, '/hook/codex', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'codex-1',
        prompt: 'nested codex'
      })
      await postToRelay(relay, '/hook/claude', {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'S-nested',
        prompt: 'nested claude'
      })
      expect(row()).toMatchObject({
        agentType: 'codex',
        state: 'working',
        providerSession: { id: 'codex-1' }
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
    } finally {
      relay.stop()
    }
  })

  it('keeps S1 as owner when a second Claude clears its chat before Codex works', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'SB1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'SB2' })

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

    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S1', tool_name: 'Bash' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
  })

  it('keeps S1 as owner when a second Claude emits SessionEnd(clear) after S1 ran a tool', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'SB1' })
    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S1', tool_name: 'Read' })
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'SB1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'SB2' })

    await postCodex({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'codex-1',
      prompt: 'nested codex'
    })
    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S1', tool_name: 'Bash' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
  })

  it('advances owner across a second /clear even after a late SessionEnd and an active Codex turn', async () => {
    await postClaude({ hook_event_name: 'UserPromptSubmit', session_id: 'S1', prompt: 'first' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S2' })
    // A second Claude clearing before S1's late SessionEnd arrives must neither steal S2 nor poison S2's next clear.
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'SB1' })
    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'SB2' })
    await postClaude({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: 'S1' })
    await postClaude({ hook_event_name: 'PreToolUse', session_id: 'S2', tool_name: 'Read' })
    await postClaude({ hook_event_name: 'Stop', session_id: 'S2' })

    // Nested Codex is still working (no Stop) when S2 itself clears into S3.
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

    await postClaude({ hook_event_name: 'SessionStart', source: 'clear', session_id: 'S3' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'done',
      sessionBoundary: true,
      providerSession: { id: 'S3' }
    })

    await postCodex({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'codex-2',
      prompt: 'second codex'
    })
    await postClaude({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'S3',
      prompt: 'back to claude'
    })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      prompt: 'back to claude',
      providerSession: { id: 'S3' }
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

    // Control returns to S1 (PostToolUse ends the Bash tool, then Stop and a new prompt follow).
    const emitted: { agentType?: string; ownerSession?: string }[] = []
    server.setListener((event) => {
      if (event.isReplay) {
        return
      }
      emitted.push({
        agentType: event.payload.agentType,
        ownerSession: event.agentPresence?.session
      })
    })
    await postClaude({ hook_event_name: 'PostToolUse', session_id: 'S1', tool_name: 'Bash' })
    expect(row()).toMatchObject({
      agentType: 'claude',
      state: 'working',
      providerSession: { id: 'S1' }
    })
    // Emitted paneOwner rotates back to S1 so renderer identity checks accept S1 over working Codex too.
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
})
