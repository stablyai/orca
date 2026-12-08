// Move… on a bridge card never fails silently: a refusal or a thrown WSL error ends in a toast.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  runWslDistroAsHost: vi.fn(),
  openWslMoveDialogFor: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/store', () => {
  const state = { runtimeEnvironments: [], settings: {}, updateSettingsOrThrow: async () => {} }
  return { useAppStore: { getState: () => state } }
})
vi.mock('../sidebar/project-admission/host-selection/wsl-host-offer-actions', () => ({
  runWslDistroAsHost: mocks.runWslDistroAsHost
}))
vi.mock('../sidebar/host-admission/wsl/add-wsl-host-distro', () => ({
  addWslHostDistro: vi.fn()
}))
vi.mock('./wsl-move-entry', () => ({ openWslMoveDialogFor: mocks.openWslMoveDialogFor }))

const { moveWslBridgeDistro } = await import('./wsl-bridge-move-distro')

beforeEach(() => {
  vi.clearAllMocks()
})

describe('moveWslBridgeDistro', () => {
  it('toasts the reason when adding the host throws, and opens no dialog', async () => {
    mocks.runWslDistroAsHost.mockRejectedValue(
      new Error(
        "Error invoking remote method 'wslHosts:add': Error: Catastrophic failure E_UNEXPECTED"
      )
    )
    await expect(moveWslBridgeDistro('orca-qa-s3a')).resolves.toBeUndefined()
    expect(mocks.openWslMoveDialogFor).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't set up the orca-qa-s3a host.", {
      description: 'Catastrophic failure E_UNEXPECTED'
    })
  })

  it('toasts when opening the dialog throws', async () => {
    mocks.runWslDistroAsHost.mockResolvedValue(null)
    mocks.openWslMoveDialogFor.mockImplementation(() => {
      throw new Error('dialog failed')
    })
    await moveWslBridgeDistro('Ubuntu')
    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't set up the Ubuntu host.", {
      description: 'dialog failed'
    })
  })

  it('opens the move dialog once the host is added', async () => {
    mocks.runWslDistroAsHost.mockResolvedValue(null)
    mocks.openWslMoveDialogFor.mockImplementation(() => {})
    await moveWslBridgeDistro('Ubuntu')
    expect(mocks.openWslMoveDialogFor).toHaveBeenCalledWith('Ubuntu')
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})
