// Move… on a bridge card never fails silently: a refusal or a thrown WSL error ends in a toast.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state: {
    runtimeEnvironments: unknown[]
    settings: Record<string, unknown>
    updateSettingsOrThrow: (updates: unknown) => Promise<void>
  } = { runtimeEnvironments: [], settings: {}, updateSettingsOrThrow: vi.fn(async () => {}) }
  return {
    toastError: vi.fn(),
    runWslDistroAsHost: vi.fn(),
    openWslMoveDialogFor: vi.fn(),
    state
  }
})

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('../sidebar/project-admission/host-selection/wsl-host-offer-actions', () => ({
  runWslDistroAsHost: mocks.runWslDistroAsHost
}))
vi.mock('../sidebar/host-admission/wsl/add-wsl-host-distro', () => ({
  addWslHostDistro: vi.fn()
}))
vi.mock('./wsl-move-entry', () => ({ openWslMoveDialogFor: mocks.openWslMoveDialogFor }))

const { moveWslBridgeDistro, shortWslFailureReason } = await import('./wsl-bridge-move-distro')

const RAW =
  'Command "sed -n \'s/.*"publicKeyB64".*/\\1/p\' < "$HOME/.orca/orca-e2ee-keypair.json"" failed (exit 4294967295): Catastrophic failure\r\nError code: Wsl/Service/E_UNEXPECTED'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.state.runtimeEnvironments = []
  mocks.state.settings = {}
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

  it('turns WSL hosts on before moving to a saved host', async () => {
    mocks.state.runtimeEnvironments = [
      { name: 'Ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
    ]
    mocks.state.settings = { experimentalWslHosts: false }
    await moveWslBridgeDistro('Ubuntu')
    expect(mocks.state.updateSettingsOrThrow).toHaveBeenCalledWith({ experimentalWslHosts: true })
    expect(mocks.runWslDistroAsHost).not.toHaveBeenCalled()
    expect(mocks.openWslMoveDialogFor).toHaveBeenCalledWith('Ubuntu', undefined)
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
