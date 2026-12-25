import type { MessagePortMain, UtilityProcess } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { BackendBootstrapSchema } from '../../shared/backend/backend-service-contract'
import { resetDesktopCoreOwnerStoreForTests } from '../startup/desktop-core-owner-store'

// Main hands its resolved WSL gate to a runtime backend, so a restarted backend never re-reads disk.
vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.2.3',
    getPath: () => '/user-data',
    getAppPath: () => '/app',
    isPackaged: false
  }
}))
vi.mock('../backend/backend-desktop-owner-watch', () => ({
  readDesktopOwnerIdentity: async () => undefined,
  createDesktopOwnerWatchServer: async () => undefined
}))
vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({
  resolvedWslHostsGate: () => ({
    state: 'serve-only',
    policy: 'block',
    movedProjects: 'bring-back'
  })
}))

import { captureBackendBootstrap, sendBackendBootstrap } from './backend-bootstrap'

afterEach(() => {
  resetDesktopCoreOwnerStoreForTests()
})

async function sentConfig(role: 'runtime' | 'usage') {
  const postMessage = vi.fn()
  const child: Pick<UtilityProcess, 'postMessage'> = { postMessage }
  const port: Pick<MessagePortMain, 'close'> = { close: () => {} }
  captureBackendBootstrap()
  sendBackendBootstrap(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The send uses only postMessage.
    child as UtilityProcess,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The port is only forwarded.
    port as MessagePortMain,
    () => true,
    role
  )
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalled())
  return BackendBootstrapSchema.parse(postMessage.mock.calls[0][0].config)
}

it("sends a runtime backend main's resolved gate, which survives the bootstrap schema", async () => {
  expect((await sentConfig('runtime')).wslHostsGate).toEqual({
    state: 'serve-only',
    policy: 'block',
    movedProjects: 'bring-back'
  })
  expect((await sentConfig('usage')).wslHostsGate).toBeUndefined()
})
