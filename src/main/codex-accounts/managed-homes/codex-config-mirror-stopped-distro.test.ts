import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type * as DistroCatalog from '../../wsl/discovery/distro-catalog'
import { listRunningWslDistrosAsync } from '../../wsl/discovery/distro-catalog'
import { resolveRunningWslDistros } from '../../wsl/discovery/wsl-running-distro-cache'
import { CodexConfigMirror } from './codex-config-mirror'

const wsl = vi.hoisted((): { running: string[] } => ({ running: [] }))
vi.mock('../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) =>
    resolveRunningWslDistros(async () => wsl.running, options)
}))
vi.mock('../../wsl/execution/wsl-guest-node-helper', () => ({
  runWslGuestNodeHelper: async () => ''
}))

const HOME = String.raw`\\wsl.localhost\Ubuntu\home\made-up\.local\share\orca\codex-accounts\a\home`
const platform = process.platform
beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }))
afterEach(() => Object.defineProperty(process, 'platform', { value: platform }))

it('reads no Codex home in a distro that stopped since the last list', async () => {
  const readHome = vi.fn((path: string) => path)
  const settings = {
    ...getDefaultSettings('/made-up'),
    codexManagedAccounts: [
      {
        id: 'a',
        email: 'a@example.invalid',
        managedHomePath: HOME,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
  }
  const mirror = new CodexConfigMirror({ getSettings: () => settings }, readHome)
  wsl.running = ['Ubuntu']
  await listRunningWslDistrosAsync()
  await mirror.safeSyncToManagedHomes()
  expect(readHome.mock.calls).toEqual([[HOME, 'a']])

  wsl.running = []
  await mirror.safeSyncToManagedHomes()
  expect(readHome).toHaveBeenCalledTimes(1)
})
