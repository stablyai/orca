import { describe, expect, it } from 'vitest'
import {
  UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
  type OrcadTerminalCensus
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { emptyOrcadActivationRecord } from './orcad-activation-record'
import { planOrcadUpdate, type OrcadUpdateForce } from './orcad-update-plan'

const record = {
  ...emptyOrcadActivationRecord(),
  active: '0.1.0+old',
  activatedAt: '2026-11-01T00:00:00.000Z'
}
const facts = { protocolVersion: 63, previousProtocolVersions: [61] }

// What the WSL incumbent reader reports once a failed wake left orcad proven dead (#52171).
const stopped: OrcadTerminalCensus = {
  ...UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
  inProcessSessions: 0,
  incumbentStopped: true,
  unansweredBecause: 'orcad 0.1.0+old is not running and could not be started: boom'
}

function plan(daemons: number[] | undefined, force?: OrcadUpdateForce) {
  return planOrcadUpdate({
    record,
    candidateVersion: '0.1.0+new',
    census: stopped,
    candidateDaemonProtocol: facts,
    ...(daemons ? { hostDaemonProtocols: daemons } : {}),
    ...(force !== undefined ? { force } : {})
  })
}

describe('planning an update past a stopped incumbent', () => {
  it('offers force past an attachable live daemon and keeps it', () => {
    expect(plan([61])).toMatchObject({
      action: 'defer',
      code: 'orcad_update_terminal_census_unavailable',
      forceable: true
    })
    // Plain Force (intent force) sends 'live-terminals'; it must pass too, keeping the daemon.
    expect(plan([61], 'live-terminals')).toMatchObject({
      action: 'proceed',
      preservesLiveDaemon: true
    })
    expect(plan([61], true)).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
  })

  it('never forces past a daemon the candidate cannot attach', () => {
    expect(plan([59], true)).toMatchObject({
      action: 'defer',
      code: 'orcad_update_strands_live_terminals'
    })
  })
})
