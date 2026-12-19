import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { resolveTerminalTarget } from './antigravity-swarm-target-resolution'

function makeRow(overrides: {
  paneKey: string
  connectionId?: string | null
  convId?: string
}): AgentStatusIpcPayload {
  return {
    paneKey: overrides.paneKey,
    state: 'working',
    prompt: '',
    agentType: 'antigravity',
    receivedAt: 0,
    stateStartedAt: 0,
    connectionId: 'connectionId' in overrides ? (overrides.connectionId ?? null) : null,
    ...(overrides.convId
      ? { providerSession: { key: 'conversation_id', id: overrides.convId } }
      : {})
  }
}

describe('resolveTerminalTarget ownership and locality', () => {
  it('rejects missing hook rows, forged conversation IDs, and remote/WSL panes, while allowing local panes', async () => {
    const ownedId = '11111111-1111-1111-1111-111111111111'
    const victimId = '22222222-2222-2222-2222-222222222222'
    const spy = vi.spyOn(agentHookServer, 'getStatusSnapshotForPane')

    try {
      // No recorded hook row: never trusts caller-supplied conversationId.
      spy.mockReturnValueOnce([])
      expect(await resolveTerminalTarget('pane-empty', victimId)).toEqual({
        ok: true,
        located: null
      })

      // Mismatched caller-supplied conversationId on an active pane is rejected.
      spy.mockReturnValueOnce([makeRow({ paneKey: 'pane-owned', convId: ownedId })])
      expect(await resolveTerminalTarget('pane-owned', victimId)).toEqual({
        ok: true,
        located: null
      })

      // Remote SSH connectionId is rejected as unsupported_location.
      spy.mockReturnValueOnce([
        makeRow({ paneKey: 'pane-ssh', connectionId: 'ssh-host-1', convId: ownedId })
      ])
      expect(await resolveTerminalTarget('pane-ssh', ownedId)).toEqual({
        ok: false,
        error: 'unsupported_location'
      })

      // WSL-relay connectionId is rejected until guest brain dirs are mapped (matches session targets).
      spy.mockReturnValueOnce([
        makeRow({ paneKey: 'pane-wsl', connectionId: 'wsl:Ubuntu', convId: ownedId })
      ])
      expect(await resolveTerminalTarget('pane-wsl', ownedId)).toEqual({
        ok: false,
        error: 'unsupported_location'
      })

      // Local pane (connectionId: null) passes locality and resolves against host brain dirs.
      spy.mockReturnValueOnce([
        makeRow({ paneKey: 'pane-local', connectionId: null, convId: ownedId })
      ])
      expect(await resolveTerminalTarget('pane-local', ownedId)).toEqual({
        ok: true,
        located: null
      })
    } finally {
      spy.mockRestore()
    }
  })
})
