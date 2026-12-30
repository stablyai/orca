import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslHostGate from '../../../wsl/host-lifecycle/wsl-host-gate'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { registerWslMoveHostAutomationsStore } from '../desktop-state/wsl-move-host-automations-rewrite'
import {
  retryWslMoveRewriteOnHostReady,
  scheduleWslMoveRewriteRetry,
  setWslMoveHostAutomationRestorer
} from './wsl-move-rewrite-retry'

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslHostGate>()),
  wslHostsServing: () => true
}))

let userDataPath: string
beforeEach(() => {
  vi.useFakeTimers()
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-rewrite-retry-'))
})
afterEach(() => {
  vi.useRealTimers()
  resetWslMoveDesktopRewriteStoresForTests()
  rmSync(userDataPath, { recursive: true, force: true })
})

function seedMove(distro: string): void {
  const move = {
    automationsToReenable: [`${distro}-nightly`],
    hostAutomationsLeftOff: [`${distro}-weekly`]
  }
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture(
      `move-${distro}`,
      'destination-committed',
      move,
      { repoIds: [distro] },
      undefined,
      distro
    )
  )
}

it('turns moved automations on as soon as their host connects, and asks no other host', async () => {
  seedMove('Ubuntu')
  seedMove('Debian')
  const enabled: string[] = []
  const restored: string[] = []
  const enable = async (environmentId: string): Promise<void> => void enabled.push(environmentId)
  registerWslMoveHostAutomationsStore({ enable }, userDataPath)
  setWslMoveHostAutomationRestorer({
    restore: async (environmentId) => void restored.push(environmentId),
    disable: async () => {}
  })
  scheduleWslMoveRewriteRetry(userDataPath)

  await retryWslMoveRewriteOnHostReady(userDataPath, 'wsl:Ubuntu')
  expect([enabled, restored]).toEqual([['wsl:Ubuntu'], ['wsl:Ubuntu']])

  await vi.advanceTimersByTimeAsync(30_000)
  expect([enabled, restored]).toEqual([
    ['wsl:Ubuntu', 'wsl:Debian'],
    ['wsl:Ubuntu', 'wsl:Debian']
  ])
})

it('asks a host again right after the timed retry during which it connected', async () => {
  seedMove('Ubuntu')
  const offline = Promise.withResolvers<void>()
  const enable = vi.fn(async () => {})
  enable.mockReturnValueOnce(offline.promise)
  registerWslMoveHostAutomationsStore({ enable }, userDataPath)
  scheduleWslMoveRewriteRetry(userDataPath)
  await vi.advanceTimersByTimeAsync(30_000)

  await retryWslMoveRewriteOnHostReady(userDataPath, 'wsl:Ubuntu')
  expect(enable).toHaveBeenCalledTimes(1)
  offline.reject(new Error('offline'))
  await vi.advanceTimersByTimeAsync(0)
  expect(enable).toHaveBeenCalledTimes(2)
})
