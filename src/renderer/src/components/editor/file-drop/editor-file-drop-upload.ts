import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WindowsPathAccess } from '../../../../../shared/file-access/windows-path-access'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function shouldUploadRemoteEditorFileDrop(
  target: RuntimeClientTarget,
  connectionId: string | null | undefined
): boolean {
  return target.kind === 'environment' || Boolean(connectionId?.trim())
}

/**
 * An OS drop on a WSL host: the paths Windows names inside its distro that `keep` accepts stay there
 * (`inPlace`, host path to dropped path), so the real file is used; every other path uploads a copy.
 */
export function splitWslHostDropPaths(
  paths: readonly string[],
  access: Pick<WindowsPathAccess, 'fromWindows'> | null,
  keep: (hostPath: string) => boolean = () => true
): { inPlace: Map<string, string>; upload: string[] } {
  const inPlace = new Map<string, string>()
  const upload: string[] = []
  for (const path of paths) {
    const hostPath = access?.fromWindows(path)
    if (hostPath && keep(hostPath)) {
      inPlace.set(hostPath, path)
    } else {
      upload.push(path)
    }
  }
  return { inPlace, upload }
}

/** Opens the dropped files the destination's WSL host reads in place; returns the paths left to upload. */
export async function openWslHostDropInPlace(
  {
    target,
    expectedExecutionHostId,
    worktreePath
  }: Pick<RuntimeFileOperationArgs, 'target' | 'expectedExecutionHostId' | 'worktreePath'>,
  paths: readonly string[],
  openHostPaths: (hostPaths: string[], onFolder: (hostPath: string) => void) => Promise<void>
): Promise<string[]> {
  // An SSH target behind a host is another machine, so only a WSL host itself reads these paths.
  const access =
    target.kind === 'environment' && expectedExecutionHostId === 'local'
      ? getWindowsPathAccess(toRuntimeExecutionHostId(target.environmentId))
      : null
  // The host serves files only inside the project, so one elsewhere in the distro still uploads.
  const { inPlace, upload } = splitWslHostDropPaths(
    paths,
    access,
    (hostPath) => getRelativePathInsideWorktree(worktreePath, hostPath) !== null
  )
  if (inPlace.size > 0) {
    // A folder still uploads, as before.
    await openHostPaths([...inPlace.keys()], (folder) => {
      const dropped = inPlace.get(folder)
      if (dropped) {
        upload.push(dropped)
      }
    })
  }
  return upload
}
