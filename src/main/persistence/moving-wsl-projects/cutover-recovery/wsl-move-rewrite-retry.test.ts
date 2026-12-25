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
  scheduleWslMoveRewriteRetry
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

it('turns moved automations on as soon as their host connects, and asks no other host', async () => {
  for (const distro of ['Ubuntu', 'Debian']) {
    const move = { automationsToReenable: [`${distro}-nightly`] }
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
  const asked: string[] = []
  const enable = async (environmentId: string): Promise<void> => void asked.push(environmentId)
  registerWslMoveHostAutomationsStore({ enable }, userDataPath)
  scheduleWslMoveRewriteRetry(userDataPath)

  await retryWslMoveRewriteOnHostReady(userDataPath, 'wsl:Ubuntu')
  expect(asked).toEqual(['wsl:Ubuntu'])

  await vi.advanceTimersByTimeAsync(30_000)
  expect(asked).toEqual(['wsl:Ubuntu', 'wsl:Debian'])
})
