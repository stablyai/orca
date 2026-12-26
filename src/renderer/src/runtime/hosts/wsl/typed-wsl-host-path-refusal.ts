import { toast } from 'sonner'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { readTypedWslHostPath } from '../../../../../shared/file-access/typed-wsl-host-path'
import { wslHostFolderRefusalTitle } from './add-repo-wsl-host-folder-picker'

/** The path to save for `hostId`, or null after telling the user why a WSL host cannot use it. */
export function typedPathForHostOrRefuse(typed: string, hostId: ExecutionHostId): string | null {
  const access = getWindowsPathAccess(hostId)
  if (!access) {
    return typed
  }
  const read = readTypedWslHostPath(typed, access)
  if (read.ok) {
    return read.path
  }
  toast.error(wslHostFolderRefusalTitle(read.rejection, access.wslDistro), {
    description: translate(
      'auto.components.sidebar.addRepoWslHostFolderPicker.typedPath',
      'Enter a Linux path, or one under \\\\wsl.localhost\\{{value0}}.',
      { value0: access.wslDistro }
    )
  })
  return null
}
