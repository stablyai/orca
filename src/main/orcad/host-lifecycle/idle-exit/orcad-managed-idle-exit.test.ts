import { describe, expect, it } from 'vitest'
import { createOrcadIdleProbes, type OrcadManagedIdleExitPorts } from './orcad-managed-idle-exit'

function ports(persistentWorkBusy: boolean): OrcadManagedIdleExitPorts {
  return {
    readClientActivity: () => ({ openConnections: 0, requestsInFlight: 0, lastRequestAt: 0 }),
    listTerminals: async () => [],
    countDaemonSessions: async () => 0,
    hasDaemon: () => false,
    agentStates: () => [],
    hasChatProviders: () => false,
    hasStagedMigration: () => false,
    persistentWorkBusy: () => persistentWorkBusy,
    automationsBusy: () => false,
    emulatorsBusy: async () => false,
    activationFenceExists: async () => false
  }
}

describe('managed idle exit and persistent work', () => {
  it('keeps orcad busy while a persistent work lease is active', async () => {
    const probe = createOrcadIdleProbes(
      { timeoutMs: 1000, activationRoot: '/tmp/activation' },
      ports(true)
    ).find((item) => item.name === 'persistant-work')
    expect(probe).toBeDefined()
    expect(await probe?.read()).toBe('busy')
  })
  it('allows idle exit after durable work has released its lease', async () => {
    const probe = createOrcadIdleProbes(
      { timeoutMs: 1000, activationRoot: '/tmp/activation' },
      ports(false)
    ).find((item) => item.name === 'persistant-work')
    expect(await probe?.read()).toBe('idle')
  })
})
