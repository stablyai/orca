import { toast } from 'sonner'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { translate } from '@/i18n/i18n'
import { readTypedWslHostPath } from '../../../../../shared/file-access/typed-wsl-host-path'
import { wslHostFolderRefusalTitle } from './add-repo-wsl-host-folder-picker'

/** The path as `hostId` spells it; as typed when the host has no spelling of it. */
export function typedPathForHost(typed: string, hostId: string | null | undefined): string {
  const access = getWindowsPathAccess(hostId)
  const read = access && readTypedWslHostPath(typed, access)
  return read?.ok ? read.path : typed
}

/** The path to use on `hostId`, or null after telling the user why a WSL host cannot use it. */
export function typedPathForHostOrRefuse(
  typed: string,
  hostId: string | null | undefined
): string | null {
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
