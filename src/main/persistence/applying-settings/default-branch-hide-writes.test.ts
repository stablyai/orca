import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { resolveHideDefaultBranchWorkspace } from '../../../shared/workspace-view/default-branch-visibility'
import { registerUIHandlers } from '../../ipc/ui'
import { CLIENT_UI_METHODS } from '../../runtime/rpc/methods/client-state/client-ui'
import type { RpcContext } from '../../runtime/rpc/core'
import type { Store } from '../loading-store/store'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from '../persistence-test-harness'

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      ipc.handlers.set(channel, handler),
    on: () => {},
    removeAllListeners: () => {},
    removeHandler: () => {}
  },
  BrowserWindow: { fromWebContents: () => null },
  webContents: { fromId: () => null }
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-default-branch-writes-'))
  ipc.handlers.clear()
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function restart(store: Store): Promise<Store> {
  await store.flushAsync()
  await closeTestStores()
  return createStore()
}

/** A paired phone or browser tab saving through RPC ui.set, as its workspace options do. */
function phoneUiSet(store: Store, updates: Partial<PersistedUIState>): void {
  const method = CLIENT_UI_METHODS.find((candidate) => candidate.name === 'ui.set')!
  const context: RpcContext = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ui.set only calls runtime.updateUIState.
    runtime: {
      updateUIState: (next: Partial<PersistedUIState>) => {
        store.updateUI(next)
        return store.getUI()
      }
    } as unknown as RpcContext['runtime'],
    caller: { kind: 'local-cli' },
    clientKind: 'mobile',
    clientCapabilities: remoteRuntimeClientCapabilities()
  }
  method.handler(method.params!.parse(updates), context)
}

describe('default-branch hide writes', () => {
  it("keeps the desktop's own Show on a new profile across restart (C2-1)", async () => {
    const store = createStore()
    expect(resolveHideDefaultBranchWorkspace(store.getUI())).toBe(true)
    registerUIHandlers(store)

    await ipc.handlers.get('ui:set')!({}, { hideDefaultBranchWorkspace: false })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ui:get handler returns store.getUI().
    const ui = ipc.handlers.get('ui:get')!() as PersistedUIState
    expect(resolveHideDefaultBranchWorkspace(ui)).toBe(false)
    expect(resolveHideDefaultBranchWorkspace((await restart(store)).getUI())).toBe(false)
  })

  it('leaves a pre-PR build reading shown after a phone Show, and never writes true to the legacy key (C2-2)', async () => {
    const defaults = getDefaultPersistedState(testState.dir)
    writeDataFile({ ...defaults, ui: { ...defaults.ui, hideDefaultBranchWorkspace: true } })
    const store = createStore()
    expect(resolveHideDefaultBranchWorkspace(store.getUI())).toBe(true)

    phoneUiSet(store, { hideDefaultBranchWorkspace: false })
    await store.flushAsync()
    expect(readPersistedState().ui.hideDefaultBranchWorkspace).toBe(false)

    phoneUiSet(store, { hideDefaultBranchWorkspace: true })
    await store.flushAsync()
    expect(resolveHideDefaultBranchWorkspace(store.getUI())).toBe(true)
    expect(readPersistedState().ui.hideDefaultBranchWorkspace).toBe(false)
  })
})
