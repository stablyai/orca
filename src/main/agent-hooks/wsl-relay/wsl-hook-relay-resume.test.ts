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
  checkFails: () => Promise<void>
  bundle: (found: boolean) => void
}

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
    'a failed running check, which starts nothing',
    'saved',
    async ({ checkFails, seenRunning }) => {
      await checkFails()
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
])('after hooks off and on, waits for a fresh Codex launch after %s', async (_case, home, act) => {
  vi.useFakeTimers()
  const flush = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(10)
  }
  const installed: string[] = []
  const checks: ((running: boolean) => void)[] = []
  const deferred: (() => unknown)[] = []
  const spawnRelay = vi.fn(() => createFakeChild().child)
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
    deferUntilRunning: (_distro, _key, task) => {
      deferred.push(task)
      return () => {}
    },
    warn: () => {},
    reportHookInstall: () => {},
    spawnRelay,
    waitForSentinel: async () => createFakeGuestTransport(['codex']).transport,
    installHooks: async () => [],
    installCodex: async (codexHome) => {
      installed.push(codexHome)
      return null
    }
  })
  await manager.ensureForDistro('Ubuntu', 'saved', 'codex')
  manager.disposeAll({ permanent: false })
  installed.length = 0
  spawnRelay.mockClear()
  manager.resumeStoppedRelays()

  await act({
    reattach: () => manager.ensureForDistro('Ubuntu'),
    launch: (newer) => manager.ensureForDistro('Ubuntu', newer, 'codex'),
    checkFails: async () => {
      checks.splice(0).forEach((resolve) => resolve(false))
      await flush()
      expect(spawnRelay).not.toHaveBeenCalled()
    },
    seenRunning: async () => {
      deferred.splice(0).forEach((task) => task())
      checks.splice(0).forEach((resolve) => resolve(true))
      await flush()
    },
    bundle: (found) => (bundleFound = found)
  })
  await flush()

  expect(installed).toEqual([])
  await manager.ensureForDistro('Ubuntu', home, 'codex')
  expect(installed).toEqual([home])
  expect(spawnRelay).toHaveBeenCalledOnce()
  manager.disposeAll()
})
