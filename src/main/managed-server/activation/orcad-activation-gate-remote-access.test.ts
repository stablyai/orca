import { expect, it } from 'vitest'
import {
  orcadSupervisorMessage,
  parseOrcadSupervisorMessage,
  type OrcadCandidateBound
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { evaluateOrcadActivation } from './orcad-activation-gate'

const EXPECTED = { buildHash: 'feedfacefeedface', fullVersion: '0.1.0+bbbbbbbbbbbb' }
const unbound: OrcadCandidateBound = {
  pid: 1,
  runtimeId: 'candidate-runtime',
  boundEndpoint: null,
  health: {
    buildHash: EXPECTED.buildHash,
    buildVersion: EXPECTED.fullVersion,
    nodeVersion: '24.0.0',
    nodeAbi: '137',
    platform: 'linux',
    arch: 'x64',
    pid: 1,
    terminalDaemon: {
      state: 'live',
      ownsFreshSessions: true,
      pid: 2,
      buildVersion: null,
      entryPath: null,
      protocolVersion: null,
      cgroupUnit: null,
      selfTest: { ok: true, coverage: 'pty-spawn', verdict: 'healthy', durationMs: 1 }
    }
  }
}

function verdictAfterIpc(bound: OrcadCandidateBound) {
  const sent = JSON.parse(JSON.stringify(orcadSupervisorMessage('txn', { kind: 'bound', bound })))
  const message = parseOrcadSupervisorMessage(sent, 'txn')
  return evaluateOrcadActivation(message?.kind === 'bound' ? message.bound : null, EXPECTED)
}

it('lets a supervised server update under the policy, which leaves it no listener', () => {
  expect(verdictAfterIpc({ ...unbound, remoteAccessDisabled: true }).decision).not.toBe('reject')
  expect(verdictAfterIpc(unbound)).toMatchObject({
    decision: 'reject',
    code: 'orcad_activation_not_listening'
  })
})

it('names the policy when a deployed server can serve no client', () => {
  expect(
    evaluateOrcadActivation(
      {
        boundEndpoint: null,
        health: unbound.health,
        pairing: { available: false, reason: 'disabled_by_policy', guidance: '' }
      },
      EXPECTED
    )
  ).toMatchObject({ decision: 'reject', code: 'orcad_activation_remote_access_disabled' })
})
