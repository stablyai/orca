import { assertTeamAllowsComputerUse } from '../computer-team-policy'
import { RuntimeClientError } from '../runtime-client-error'
import type {
  ComputerUsePermissionId,
  ComputerUsePermissionResetResult,
  ComputerUsePermissionSetupResult
} from '#shared/computer/computer-use-permissions-types'

export function openComputerUsePermissions(
  permissionId?: ComputerUsePermissionId,
  _options: { locale?: string; skipGranted?: boolean } = {}
): Promise<ComputerUsePermissionSetupResult> {
  assertTeamAllowsComputerUse()
  if (process.platform === 'darwin') {
    return Promise.reject(
      new RuntimeClientError(
        'approval_required',
        'Permission setup requires computer privileged-run and local operator biometric approval.'
      )
    )
  }
  return Promise.resolve({
    platform: process.platform,
    helperAppPath: null,
    permissionId,
    openedSettings: false,
    launchedHelper: false,
    permissions: [
      { id: 'accessibility', status: 'unsupported' },
      { id: 'screenshots', status: 'unsupported' }
    ],
    nextStep: null
  })
}

export function resetComputerUsePermissions(): Promise<ComputerUsePermissionResetResult> {
  assertTeamAllowsComputerUse()
  if (process.platform === 'darwin') {
    return Promise.reject(
      new RuntimeClientError(
        'approval_required',
        'Permission reset requires direct operator action in macOS.'
      )
    )
  }
  return Promise.resolve({
    platform: process.platform,
    helperAppPath: null,
    helperUnavailableReason: null,
    bundleId: null,
    permissions: [
      { id: 'accessibility', status: 'unsupported' },
      { id: 'screenshots', status: 'unsupported' }
    ]
  })
}
