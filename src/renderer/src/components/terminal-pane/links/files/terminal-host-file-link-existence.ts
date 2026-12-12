import { hasRemoteRuntimeOwner } from '@/runtime/files/runtime-file-routing'
import type { FileLinkTarget } from './terminal-file-link-target'
import { HostFileRefusal } from '../../host-files/host-file-refusal'
import {
  isHostWorkspaceRoot,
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

/** Ask the host directly using click eligibility; reject uncertainty so an outage never masquerades as absence. */
export async function checkHostFileLinkTargetExists(
  target: FileLinkTarget,
  options: { terminalHandle?: string | null; hostFileOnly?: boolean } = {}
): Promise<boolean> {
  // Why: an unprompted stat of a network share can send the user's credentials to its server.
  if (/^[\\/]{2}/.test(target.absolutePath)) {
    return false
  }
  try {
    const resolved = await resolveHostWorkspaceFile(target.fileContext, target.absolutePath, {
      existenceOnly: true,
      terminalHandle: options.terminalHandle,
      ...(options.hostFileOnly ? { hostFileOnly: true } : {})
    })
    // Why: a folder link opens only by switching to the workspace it names.
    return target.hostWorkspaceRootOnly ? isHostWorkspaceRoot(resolved) : resolved !== null
  } catch (error) {
    if (!(error instanceof HostFileRefusal)) {
      throw error
    }
    return false
  }
}

/** Ask the host using click eligibility; reject uncertainty so an outage never masquerades as absence. */
export async function hostFileLinkTargetExists(
  target: FileLinkTarget,
  cache: TerminalPathExistsCache,
  terminalHandle: string | null | undefined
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
  const exists = await checkHostFileLinkTargetExists(target, { terminalHandle })
  writeTerminalPathExistence(cache, target.cacheKey, exists, probe)
  return exists
}
