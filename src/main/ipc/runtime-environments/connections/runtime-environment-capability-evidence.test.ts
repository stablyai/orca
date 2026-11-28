import { describe, expect, it } from 'vitest'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  applyRuntimeEnvironmentCapabilityVerdict,
  captureRuntimeEnvironmentCapabilityEvidence,
  clearRuntimeEnvironmentCapabilityEvidence
} from './runtime-environment-capability-evidence'

const connection = pairedRuntimeConnectionFromOffer({
  v: 2,
  endpoint: 'ws://127.0.0.1:6768',
  deviceToken: 'device-token',
  publicKeyB64: Buffer.alloc(32, 1).toString('base64')
})

describe('capability evidence across a server removal', () => {
  it('refuses a verdict a call captured before the server was removed and saved again', () => {
    const beforeRemoval = captureRuntimeEnvironmentCapabilityEvidence('wsl:ubuntu', connection)
    clearRuntimeEnvironmentCapabilityEvidence('wsl:ubuntu')
    captureRuntimeEnvironmentCapabilityEvidence('wsl:ubuntu', connection)

    expect(
      applyRuntimeEnvironmentCapabilityVerdict({
        evidence: beforeRemoval,
        verdict: 'absent',
        runtimeId: 'runtime-a'
      })
    ).toBe(false)
  })
})
