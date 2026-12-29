import { afterEach, expect, it, vi } from 'vitest'
import { createFakeChild, createFakeGuestTransport } from './wsl-hook-relay-guest.test-fixture'
import { WslHookRelayManager } from './wsl-hook-relay-manager'

afterEach(() => {
  vi.useRealTimers()
})

type Relays = {
  reattach: () => Promise<void>
  launch: (home: string) => Promise<void>
  seenRunning: () => Promise<void>
  bundle: (found: boolean) => void
}

// The Codex home is only in memory: a relay that starts without it never gets its missing hook back.
it.each<[string, string, (relays: Relays) => Promise<void>]>([
  [
    'a pane reattach that beats the running check',
    'saved',
    async ({ reattach, seenRunning }) => {
      await reattach()
      await seenRunning()
    }
  ],
  [
    'a start that found no bundle',
    'saved',
    async ({ reattach, seenRunning, bundle }) => {
      bundle(false)
      await seenRunning()
      bundle(true)
      await reattach()
    }
  ],
  [
    'a newer home whose own start found no bundle',
    'newer',
    async ({ launch, seenRunning, bundle }) => {
      bundle(false)
      await launch('newer')
      bundle(true)
      await seenRunning()
    }
  ]
])('after hooks off and on, keeps the Codex home through %s', async (_case, home, act) => {
  vi.useFakeTimers()
  const flush = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(10)
  }
  const installed: string[] = []
  const checks: ((running: boolean) => void)[] = []
  let bundleFound = true
  const manager = new WslHookRelayManager({
    platform: () => 'win32',
    remoteHooksEnabled: () => true,
    managedHookSettings: () => null,
    blockedForExec: async () => null,
    hookCoordsEnv: () => ({ ORCA_AGENT_HOOK_PORT: '1234', ORCA_AGENT_HOOK_TOKEN: 'tok' }),
    instanceKey: () => 'test-instance',
    resolveBundle: () => (bundleFound ? { jsPath: '/fake/bundle.js', version: '1.0.0' } : null),
    bridgePtyPresence: { count: () => 1, onChange: () => () => {} },
    pluginSources: () => ({}),
    isDistroRunning: () => new Promise((resolve) => checks.push(resolve)),
    warn: () => {},
    reportHookInstall: () => {},
    spawnRelay: () => createFakeChild().child,
    waitForSentinel: async () => createFakeGuestTransport(['codex']).transport,
    installHooks: async () => [],
    installCodex: async (codexHome) => {
      installed.push(codexHome)
      return null
    }
  })
  await manager.ensureForDistro('Ubuntu', 'saved')
  manager.disposeAll({ permanent: false })
  installed.length = 0
  manager.resumeStoppedRelays()

  await act({
    reattach: () => manager.ensureForDistro('Ubuntu'),
    launch: (newer) => manager.ensureForDistro('Ubuntu', newer),
    seenRunning: async () => {
      checks.splice(0).forEach((resolve) => resolve(true))
      await flush()
    },
    bundle: (found) => (bundleFound = found)
  })
  await flush()

  expect(installed).toEqual([home])
  manager.disposeAll()
})
