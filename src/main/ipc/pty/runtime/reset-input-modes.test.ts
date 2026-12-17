import { afterEach, describe, expect, it, vi } from 'vitest'
import { setWindowPtyRelayLists } from '../../../runtime/client/events/window-relay-guard'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { resetInputModesFromRuntimeController } from './reset-input-modes'

const { resetInputModes } = vi.hoisted(() => ({ resetInputModes: vi.fn(async () => {}) }))

vi.mock('../provider/registry', () => ({
  getProviderForPty: () => ({ resetInputModes })
}))

function fixture() {
  const send = vi.fn()
  const invalidateHiddenRendererPtyTail = vi.fn()
  const mainWindow = { isDestroyed: () => false, webContents: { send } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the operation reads only these two dependencies.
  const deps = {
    resolvePtyHolderWindow: () => mainWindow,
    invalidateHiddenRendererPtyTail
  } as unknown as PtyRuntimeControllerDeps
  return { deps, send, invalidateHiddenRendererPtyTail }
}

afterEach(() => {
  setWindowPtyRelayLists(null)
  vi.clearAllMocks()
})

describe('runtime input mode reset', () => {
  it('grounds the owner window and the standard provider', async () => {
    const { deps, send, invalidateHiddenRendererPtyTail } = fixture()
    const ptyId = 'repo::/fixture@@standard'
    await resetInputModesFromRuntimeController(deps, ptyId)
    expect(invalidateHiddenRendererPtyTail).toHaveBeenCalledWith(ptyId)
    expect(send).toHaveBeenCalledWith('pty:resetInputModes:request', { ptyId })
    expect(resetInputModes).toHaveBeenCalledWith(ptyId)
  })

  it('resets a teammate terminal without notifying the owner window', async () => {
    const { deps, send } = fixture()
    const ptyId = 'repo::/fixture@@teammate'
    setWindowPtyRelayLists({ heldPty: (id) => id === ptyId, heldPage: () => false })
    await resetInputModesFromRuntimeController(deps, ptyId)
    expect(send).not.toHaveBeenCalled()
    expect(resetInputModes).toHaveBeenCalledWith(ptyId)
  })

  it('leaves Rex stream, window and provider untouched when reset is unsupported', async () => {
    const { deps, send, invalidateHiddenRendererPtyTail } = fixture()
    await expect(
      resetInputModesFromRuntimeController(deps, 'repo::/fixture@@rex-fixture')
    ).rejects.toThrow('Rex input mode reset unsupported')
    expect(send).not.toHaveBeenCalled()
    expect(resetInputModes).not.toHaveBeenCalled()
    expect(invalidateHiddenRendererPtyTail).not.toHaveBeenCalled()
  })
})
