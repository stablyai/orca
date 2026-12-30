import type {
  ComputerUsePermissionId,
  ComputerUsePermissionSetupResult
} from '../../shared/computer/computer-use-permissions-types'
import { assertTeamAllowsComputerUse } from '../computer/computer-team-policy'
import { resolveMacOSComputerUseAppPathAsync } from '../computer/macos-native/macos-native-provider-paths'
import { requestPrivilegedCuaRun } from '../computer/privileged/privileged-cua-client'
import { openComputerUsePermissions } from '../computer/macos-permissions/macos-computer-use-permissions'
import { RuntimeClientError } from '../computer/runtime-client-error'

// Human desktop IPC only; never registered as an agent/RPC method or an approval grant.
export async function openDesktopComputerUseSetup(
  id: ComputerUsePermissionId = 'accessibility',
  signal?: AbortSignal
): Promise<ComputerUsePermissionSetupResult> {
  assertTeamAllowsComputerUse()
  if (!['accessibility', 'screenshots'].includes(id)) {
    throw new RuntimeClientError('invalid_params', 'Unknown permission pane.')
  }
  if (process.platform !== 'darwin') {
    return openComputerUsePermissions(id)
  }
  await requestPrivilegedCuaRun(id, signal)
  return {
    platform: 'darwin',
    helperAppPath: await resolveMacOSComputerUseAppPathAsync(),
    permissionId: id,
    openedSettings: true,
    launchedHelper: false,
    nextStep: 'Grant or deny this permission directly in macOS System Settings.'
  }
}
