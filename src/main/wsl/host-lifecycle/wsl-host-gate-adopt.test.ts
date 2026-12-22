import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslHostsPolicyState } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'

// Main resolves the gate at launch and hands it to the backend core it spawns: every reader in the
// backend must then answer as main's does, including serve-only and a cached policy block.
const GATE_STATE_ENV = 'ORCA_WSL_HOSTS_GATE_STATE'

// A fresh module graph per process: main's, then the backend's.
async function processGate() {
  vi.resetModules()
  const gate = await import('./wsl-host-gate')
  const shared = await import('../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate')
  return { gate, shared }
}

type Gate = Awaited<ReturnType<typeof processGate>>

function readers({ gate, shared }: Gate) {
  return {
    gateOpen: gate.wslHostsGateOpen(),
    serving: gate.wslHostsServing(),
    acceptNewWork: gate.wslHostsAcceptNewWork(),
    policyBlocked: gate.wslHostsPolicyBlocked(),
    state: gate.wslHostsGateState(),
    policy: gate.wslHostsAppliedPolicyState(),
    movedProjects: gate.wslHostsAppliedMovedProjects(),
    sharedServing: shared.isWslHostsServing(process.env),
    publishedState: process.env[GATE_STATE_ENV]
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  delete process.env[GATE_STATE_ENV]
})

const launches: {
  name: string
  internalGate: string
  policy: WslHostsPolicyState
  savedHost: boolean
  state: string
}[] = [
  { name: 'open', internalGate: '1', policy: 'allow', savedHost: false, state: 'open' },
  { name: 'serve-only', internalGate: '0', policy: 'allow', savedHost: true, state: 'serve-only' },
  {
    name: 'a policy block with saved work',
    internalGate: '1',
    policy: 'block',
    savedHost: true,
    state: 'serve-only'
  },
  { name: 'a policy block', internalGate: '1', policy: 'block', savedHost: false, state: 'closed' }
]

describe("the backend core adopts main's resolved WSL hosts gate", () => {
  it.each(launches)('answers as main does: $name', async (launch) => {
    vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', launch.internalGate)
    const main = await processGate()
    main.shared.ignoreInheritedWslHostsGateState()
    await main.gate.configureWslHostsGate({
      hasSavedWslHost: () => launch.savedHost,
      hasWslMoveCutover: () => false,
      policy: () => launch.policy,
      movedProjects: () => 'bring-back'
    })
    const expected = readers(main)
    expect(expected.state).toBe(launch.state)
    const handedOver = main.gate.resolvedWslHostsGate()

    const backend = await processGate()
    // As backend-entry does: the inherited value is not trusted, so the gate comes from main.
    backend.shared.ignoreInheritedWslHostsGateState()
    backend.gate.adoptWslHostsGate(handedOver)
    expect(readers(backend)).toEqual(expected)
  })
})
