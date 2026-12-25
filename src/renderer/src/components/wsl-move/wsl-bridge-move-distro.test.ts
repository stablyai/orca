// Move… on a bridge card never fails silently: a refusal or a thrown WSL error ends in a toast.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shortWslFailureReason } from './wsl-failure-reason'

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

const RAW =
  'Command "sed -n \'s/.*"publicKeyB64".*/\\1/p\' < "$HOME/.orca/orca-e2ee-keypair.json"" failed (exit 4294967295): Catastrophic failure\r\nError code: Wsl/Service/E_UNEXPECTED'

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
      id: 'wsl-bridge-move-failed:orca-qa-s3a',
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
      id: 'wsl-bridge-move-failed:ubuntu',
      description: 'dialog failed'
    })
  })

  it("shows a refusal's short WSL reason, never the command, once per distro", async () => {
    mocks.runWslDistroAsHost.mockResolvedValue({ ok: false, kind: 'failed', message: RAW })
    await moveWslBridgeDistro('orca-qa-s3a')
    await moveWslBridgeDistro('orca-qa-s3a')
    const expected = [
      "Couldn't set up the orca-qa-s3a host.",
      {
        id: 'wsl-bridge-move-failed:orca-qa-s3a',
        description: 'Catastrophic failure (Wsl/Service/E_UNEXPECTED)'
      }
    ]
    // Same id both times, so sonner replaces the toast instead of stacking a second one.
    expect(mocks.toastError.mock.calls).toEqual([expected, expected])
  })

  it('opens the move dialog once the host is added', async () => {
    mocks.runWslDistroAsHost.mockResolvedValue(null)
    mocks.openWslMoveDialogFor.mockImplementation(() => {})
    await moveWslBridgeDistro('Ubuntu')
    expect(mocks.openWslMoveDialogFor).toHaveBeenCalledWith('Ubuntu', undefined)
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})

describe('shortWslFailureReason', () => {
  it("keeps WSL's reason and code, and drops a bare command line", () => {
    expect(shortWslFailureReason(RAW)).toBe('Catastrophic failure (Wsl/Service/E_UNEXPECTED)')
    expect(shortWslFailureReason('Command "cat ~/.orca/x" failed (exit 1): ')).toBeNull()
    expect(shortWslFailureReason('Command "cat ~/.orca/x" timed out')).toBeNull()
    expect(shortWslFailureReason('The distro is busy.')).toBe('The distro is busy.')
    expect(shortWslFailureReason(`${'a'.repeat(199)}😀 tail`)).toBe('a'.repeat(199))
  })
})
