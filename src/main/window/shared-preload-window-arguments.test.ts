import type * as Owner from '../../shared/backend/desktop-core-owner-switch'
import { afterEach, expect, it, vi } from 'vitest'
import { BUN_AOT_RUNTIME_ACTIVE_ARGUMENT } from '../../shared/runtime/bun-aot-runtime-contract'
import {
  TOPO_DESKTOP_BUN_AOT_RUNTIME_ENV,
  TOPO_DISABLE_BUN_AOT_RUNTIME_ENV,
  setInstalledBunAotRuntimePath
} from '../../shared/runtime/desktop-bun-aot-runtime'
import { mainProcessState } from '../startup/main-process-state'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'

vi.mock('../startup/main-process-state', () => ({ mainProcessState: { isServeMode: false } }))
vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({ wslHostsWindowArguments: () => [] }))
vi.mock('../../shared/backend/desktop-core-owner-switch', async (importOriginal) => ({
  ...(await importOriginal<typeof Owner>()),
  TOPO_DESKTOP_CORE_OWNER_IS_BACKEND: true
}))

afterEach(() => {
  setInstalledBunAotRuntimePath(null)
  vi.unstubAllEnvs()
})

it('keeps serve windows main-owned even with backend ownership requested', () => {
  expect(sharedPreloadWindowArguments()).toContain('--topo-desktop-core-owner=backend')
  mainProcessState.isServeMode = true
  expect(sharedPreloadWindowArguments()).not.toContain('--topo-desktop-core-owner=backend')
})

it('passes the Bun AOT active preload argument only when the session booted on Bun AOT', () => {
  vi.stubEnv(TOPO_DISABLE_BUN_AOT_RUNTIME_ENV, '')
  vi.stubEnv(TOPO_DESKTOP_BUN_AOT_RUNTIME_ENV, '')
  expect(sharedPreloadWindowArguments()).not.toContain(BUN_AOT_RUNTIME_ACTIVE_ARGUMENT)
  setInstalledBunAotRuntimePath('/opt/topo/topo-runtime')
  expect(sharedPreloadWindowArguments()).toContain(BUN_AOT_RUNTIME_ACTIVE_ARGUMENT)
})
