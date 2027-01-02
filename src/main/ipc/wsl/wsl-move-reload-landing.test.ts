import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { WSL_MOVE_CUTOVER_PHASES } from '#shared/wsl-move/wsl-move-cutover'
import type { WindowItemRemap } from '#shared/window-ownership/window-claim-workspace-migration'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { writeWslMoveCutover } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  reloadWslMoveWindowsNow,
  setWslMoveReloadableWindows,
  setWslMoveReloadLanding
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'

const userData = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.path },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../persistence/moving-wsl-projects/startup/wsl-move-main-registration', () => ({
  ensureWslMoveStartupRegisteredInMain: () => {}
}))

import { registerWslMoveWiring } from './wsl-move-driver-wiring'
import { wslMoveMainPorts } from './wsl-move-main-ports'

afterEach(() => {
  setWslMoveReloadableWindows(() => [])
  setWslMoveReloadLanding(() => {})
  rmSync(userData.path, { recursive: true, force: true })
})

it('points the windows at the host copies of their projects before they reload', async () => {
  userData.path = mkdtempSync(join(tmpdir(), 'wsl-move-landing-'))
  const committed = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
  for (const phase of WSL_MOVE_CUTOVER_PHASES.slice(0, committed + 1)) {
    writeWslMoveCutover(userData.path, wslMoveCutoverFixture('move-1', phase))
  }
  const steps: string[] = []
  const windowOwnership = {
    remapItems: (remap: WindowItemRemap) => steps.push(`${remap.projectHost?.('local', 'repo-1')}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the landing reads only the UI state.
  const store = { getUI: () => ({}), updateUI: () => {} } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the landing uses only the window ownership.
  const runtime = { parts: { window: { windowOwnership } } } as never
  registerWslMoveWiring(
    store,
    runtime,
    { list: () => null, settled: () => false },
    wslMoveMainPorts()
  )
  const loaded: (() => void)[] = []
  setWslMoveReloadableWindows(() => [
    {
      isDestroyed: () => false,
      reload: () => {
        steps.push('reload')
        loaded.forEach((listener) => listener())
      },
      lockAndSave: async () => ({ saved: true, unsavedFiles: [] }),
      unsavedFiles: async () => [],
      unlock: () => {},
      allowUnload: () => () => {},
      onPageLeft: () => () => {},
      onLoadedOrGone: (listener) => {
        loaded.push(listener)
        return () => {}
      }
    }
  ])

  await reloadWslMoveWindowsNow()

  expect(steps).toEqual(['runtime:wsl%3AUbuntu', 'reload'])
})
