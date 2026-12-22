import { describe, expect, it } from 'vitest'
import {
  OrcadTerminalCensusSchema,
  type OrcadTerminalCensus
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { emptyOrcadActivationRecord } from './orcad-activation-record'
import { orcadUpdatePlanner } from './orcad-activation-census'
import { CURRENT_ORCAD_DAEMON_PROTOCOL } from './orcad-daemon-protocol-crossing'
import { planOrcadUpdate } from './orcad-update-plan'

const record = { ...emptyOrcadActivationRecord(), active: 'v1' }
const terminals = {
  liveSessions: 2,
  startedSinceActivation: 0,
  daemonProtocolVersion: 75,
  daemonProtocolVersions: [75],
  inProcessSessions: 0,
  chatSessions: 0,
  liveRelays: 0
}
const withChat = { ...terminals, liveSessions: 3, liveRelays: 1, chatSessions: 1 }

function plan(census: OrcadTerminalCensus, allowSessionHandoff = true) {
  return planOrcadUpdate({
    record,
    candidateVersion: 'v2',
    candidateDaemonProtocol: { protocolVersion: 75, previousProtocolVersions: [74] },
    census: OrcadTerminalCensusSchema.parse(census),
    allowSessionHandoff
  })
}

describe('managed server session handoff', () => {
  it('keeps same-protocol terminals on explicit Update, but still defers on reconnect', () => {
    expect(plan(terminals)).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
    expect(plan(terminals, false)).toMatchObject({ action: 'defer' })
  })

  it('requires the outgoing host to confirm it can hand back every chat, even with matching counts', () => {
    const kept = { ...withChat, chatsStoppedByQuit: 0 }
    expect(plan(kept)).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
    expect(plan(kept, false)).toMatchObject({ action: 'defer' })
    expect(plan({ ...kept, liveSessions: 1 })).toMatchObject({ action: 'proceed' })
    for (const census of [
      withChat,
      { ...kept, chatsStoppedByQuit: 1 },
      { ...kept, chatsStoppedByQuit: null },
      { ...kept, liveSessions: 0, liveRelays: 0, chatsStoppedByQuit: 1 },
      { ...kept, liveSessions: 1, liveRelays: 2, chatSessions: 2 },
      { ...kept, chatSessions: null },
      { ...kept, liveRelays: 0 },
      { ...kept, liveRelays: null },
      { ...kept, inProcessSessions: null },
      { ...kept, inProcessSessions: 1 },
      { ...kept, daemonProtocolVersion: 74, daemonProtocolVersions: [74] },
      { ...kept, daemonProtocolVersion: null, daemonProtocolVersions: [74, 75] },
      { ...kept, daemonProtocolVersions: [75, 76] }
    ]) {
      expect(plan(census), JSON.stringify(census)).toMatchObject({ action: 'defer' })
    }
  })

  it('requires a fresh handoff decision with admission closed before stopping the host', () => {
    const protocol = CURRENT_ORCAD_DAEMON_PROTOCOL.protocolVersion
    const census = {
      ...withChat,
      daemonProtocolVersion: protocol,
      daemonProtocolVersions: [protocol],
      chatsStoppedByQuit: 0
    }
    const decide = orcadUpdatePlanner(record, 'v2', { allowSessionHandoff: true })
    expect(decide(census).action).toBe('proceed')
    const final = (changes: Partial<OrcadTerminalCensus>) =>
      decide({ ...census, ...changes }, undefined, 'recount').action
    expect(final({})).toBe('defer')
    expect(final({ admissionClosedUntil: 0 })).toBe('defer')
    const admissionClosedUntil = 60_000
    expect(final({ admissionClosedUntil, chatsStoppedByQuit: 1 })).toBe('defer')
    expect(final({ admissionClosedUntil })).toBe('proceed')
  })
})
