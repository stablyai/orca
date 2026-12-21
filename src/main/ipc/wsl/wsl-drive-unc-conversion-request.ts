/** The renderer's D1c convert request, checked before anything is read. */
import type { WslDriveUncConversionRequest } from '../../../shared/wsl-move/wsl-drive-unc-conversion-types'

export function parseWslDriveUncConversionRequest(value: unknown): WslDriveUncConversionRequest {
  const record = typeof value === 'object' && value !== null ? value : {}
  const distro = 'distro' in record ? record.distro : undefined
  const repoIds = 'repoIds' in record ? record.repoIds : undefined
  const folderWorkspaceIds = 'folderWorkspaceIds' in record ? record.folderWorkspaceIds : []
  if (
    typeof distro !== 'string' ||
    !distro ||
    !isIdList(repoIds) ||
    !isIdList(folderWorkspaceIds)
  ) {
    throw new Error('wsl_drive_unc_invalid_args')
  }
  const accepted = 'acceptWorktreeLinks' in record ? record.acceptWorktreeLinks : undefined
  return {
    distro,
    repoIds,
    folderWorkspaceIds,
    ...(isPathList(accepted) ? { acceptWorktreeLinks: accepted } : {})
  }
}

function isPathList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((path) => typeof path === 'string')
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && id.length > 0)
}
