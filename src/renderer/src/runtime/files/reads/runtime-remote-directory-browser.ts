import { browseRuntimeSshDirectory } from '@/runtime/hosts/ssh/runtime-ssh-target-management'
import { browseRuntimeServerDirectory } from './runtime-server-directory-browser'

export async function browseRemoteHostDirectory({
  dirPath,
  targetId,
  runtimeEnvironmentId
}: {
  dirPath: string
  targetId?: string
  runtimeEnvironmentId?: string
}) {
  if (runtimeEnvironmentId) {
    // With a target ID, only the paired server can dial its own SSH host.
    return targetId
      ? browseRuntimeSshDirectory(runtimeEnvironmentId, targetId, dirPath)
      : browseRuntimeServerDirectory(runtimeEnvironmentId, dirPath, { wake: true })
  }
  if (targetId) {
    return window.api.ssh.browseDir({ targetId, dirPath })
  }
  throw new Error('Remote directory browser requires a host')
}
