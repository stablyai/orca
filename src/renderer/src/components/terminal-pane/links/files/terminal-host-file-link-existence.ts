import { hasRemoteRuntimeOwner } from '@/runtime/files/runtime-file-routing'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { runtimeHostPathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createPathExistenceBatch } from '../../../../../../shared/file-access/path-existence-batch'
import type { FileLinkTarget } from './terminal-file-link-target'
import { HostFileRefusal } from '@/lib/files/open/host-file-refusal'
import {
  isHostWorkspaceRoot,
  resolveHostWorkspaceFile
} from '@/lib/files/open/terminal-host-workspace-file'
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

type HostPathGroup = {
  context: RuntimeFileOperationArgs
  pairingRevision?: number
  filesOnly: boolean
}

const sharedHostPathExistenceBatch = createPathExistenceBatch<HostPathGroup>({
  groupKey: ({ context, pairingRevision, filesOnly }) =>
    JSON.stringify([
      context.target.kind === 'environment' ? context.target.environmentId : null,
      context.worktreeId,
      pairingRevision,
      filesOnly
    ]),
  run: (group, paths) =>
    runtimeHostPathsExist(group.context, paths, group.pairingRevision, {
      filesOnly: group.filesOnly
    })
})

/** Batched stat-only check for paired-host paths outside the workspace (microtask-coalesced, <= 128/RPC). */
export function checkHostFileLinkTargetExistsBatched(
  target: FileLinkTarget,
  options: { filesOnly?: boolean } = {}
): Promise<boolean> {
  // Why: an unprompted stat of a network share can send the user's credentials to its server.
  if (/^[\\/]{2}/.test(target.absolutePath)) {
    return Promise.resolve(false)
  }
  const pairingRevision =
    target.fileContext.target.kind === 'environment'
      ? captureRuntimeEnvironmentRequestRevision(target.fileContext.target.environmentId)
      : undefined
  return sharedHostPathExistenceBatch(
    {
      context: target.fileContext,
      pairingRevision,
      filesOnly: options.filesOnly === true
    },
    target.absolutePath
  )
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

/** For a path only a table-cell reading names: one row can yield hundreds, so they share batched stats. */
export async function hostTableCellFileExists(
  target: FileLinkTarget,
  cache: TerminalPathExistsCache
): Promise<boolean> {
  if (target.hostWorkspaceRootOnly) {
    return false
  }
  const cached = readTerminalPathExistence(cache, target.cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const probe = startTerminalPathExistsProbe()
  const exists = await checkHostFileLinkTargetExistsBatched(target, { filesOnly: true })
  // Why: false can also mean a folder or an older server, which the single check may still link.
  if (exists) {
    writeTerminalPathExistence(cache, target.cacheKey, exists, probe)
  }
  return exists
}
