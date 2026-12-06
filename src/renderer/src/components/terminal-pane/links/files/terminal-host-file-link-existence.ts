import { hasRemoteRuntimeOwner } from '@/runtime/files/runtime-file-routing'
import type { FileLinkTarget } from './terminal-file-link-target'
import { HostFileRefusal } from '../../host-files/host-file-refusal'
import {
  isHostWorkspaceRoot,
  statHostFileLink,
  resolveHostWorkspaceFile
} from '../../host-files/terminal-host-workspace-file'
import {
  readTerminalPathExistence,
  writeTerminalPathExistence,
  startTerminalPathExistsProbe,
  type TerminalPathExistsCache
} from './terminal-path-exists-cache'

/** A paired-server path outside the terminal's workspace: only its host can say whether it opens. */
export function isHostPathOutsideWorkspace(target: FileLinkTarget): boolean {
  return !target.isRemoteRuntimePath && hasRemoteRuntimeOwner(target.fileContext)
}

/** Ask the host using click eligibility; reject uncertainty so an outage never masquerades as absence. */
export async function hostFileLinkTargetExists(
  target: FileLinkTarget,
  cache: TerminalPathExistsCache,
  terminalHandle: string | null | undefined,
  hostFileOnly = false
): Promise<boolean> {
  // Why: an unprompted stat of a network share can send the user's credentials to its server.
  if (/^[\\/]{2}/.test(target.absolutePath)) {
    return false
  }
  const cached = readTerminalPathExistence(cache, target.cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const probe = startTerminalPathExistsProbe()
  let exists: boolean
  try {
    if (hostFileOnly) {
      const file = await statHostFileLink(target.fileContext, target.absolutePath)
      exists = Boolean(
        file?.exists &&
        file.absolutePath &&
        (target.hostWorkspaceRootOnly
          ? file.isDirectory && file.relativePath === ''
          : !file.isDirectory || file.relativePath !== null)
      )
    } else {
      const file = await resolveHostWorkspaceFile(target.fileContext, target.absolutePath, {
        existenceOnly: true,
        terminalHandle
      })
      exists = target.hostWorkspaceRootOnly ? isHostWorkspaceRoot(file) : file !== null
    }
  } catch (error) {
    if (!(error instanceof HostFileRefusal)) {
      throw error
    }
    exists = false
  }
  writeTerminalPathExistence(cache, target.cacheKey, exists, probe)
  return exists
}
