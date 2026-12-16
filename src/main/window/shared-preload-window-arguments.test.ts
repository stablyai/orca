import type * as Owner from '../../shared/backend/desktop-core-owner-switch'
import { expect, it, vi } from 'vitest'
import { mainProcessState } from '../startup/main-process-state'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'

vi.mock('../startup/main-process-state', () => ({ mainProcessState: { isServeMode: false } }))
vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({ wslHostsWindowArguments: () => [] }))
vi.mock('../../shared/backend/desktop-core-owner-switch', async (importOriginal) => ({
  ...(await importOriginal<typeof Owner>()),
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
}))

it('keeps serve windows main-owned even with backend ownership requested', () => {
  expect(sharedPreloadWindowArguments()).toContain('--orca-desktop-core-owner=backend')
  mainProcessState.isServeMode = true
  expect(sharedPreloadWindowArguments()).not.toContain('--orca-desktop-core-owner=backend')
})
