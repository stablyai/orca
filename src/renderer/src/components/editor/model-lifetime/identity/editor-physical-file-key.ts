import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  resolvedEditorModelOwnerKey,
  resolveEditorModelOwner
} from '@/lib/editor/monaco/editor-model-owner'
import {
  editorBufferOwnerPathKey,
  isLocalWindowsEditorOwner
} from '@/store/slices/editor/buffers/editor-buffer-identity'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'

/** The physical file `filePath` names on `file`'s host; null while that host is unknown. */
export function editorPhysicalFileKey(
  state: WorktreeOperationRouteState,
  file: Parameters<typeof resolveEditorModelOwner>[0],
  filePath: string
): string | null {
  const owner = resolveEditorModelOwner(file, state)
  const ownerKey = resolvedEditorModelOwnerKey(owner)
  if (ownerKey === null) {
    return null
  }
  // Unify WSL UNC aliases using a tuple so a real share named wsl cannot collide.
  // Otherwise use host path rules: Windows model-URI normalization would conflate distinct backslash/slash paths on POSIX hosts.
  const wsl = isLocalWindowsEditorOwner(owner) ? parseWslUncPath(filePath) : null
  const pathKey = wsl
    ? ['wsl', wsl.distro.toLowerCase(), wsl.linuxPath]
    : editorBufferOwnerPathKey(filePath, owner)
  return JSON.stringify([ownerKey, pathKey])
}
