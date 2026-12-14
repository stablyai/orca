import type { MarkdownDocument } from '../../../../../shared/file-listing/file-document'
import { areRuntimePathsIdenticalForWorkspaceProof } from '../../../../../shared/file-access/cross-platform-path'
import type { WorkspaceContainmentStatus } from '../../../../../shared/rpc-contract/filesystem/files-params'
import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import {
  assertLocalFilesystemFallbackAllowed,
  getExpectedExecutionHostId,
  getRemoteFileArgs,
  getRemoteWorkspaceContainmentPaths,
  localAccess
} from '../runtime-file-routing'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'

export async function listRuntimeMarkdownDocuments(
  context: RuntimeFileOperationArgs,
  rootPath: string
): Promise<MarkdownDocument[]> {
  const target = context.target
  if (target.kind !== 'environment' || !context.worktreeId) {
    return window.api.fs.listMarkdownDocuments({
      rootPath,
      connectionId: context.connectionId
    })
  }
  return callRuntimeRpc<MarkdownDocument[]>(
    target,
    'files.listMarkdownDocuments',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId) },
    { timeoutMs: 15_000 }
  )
}

export async function statRuntimePath(
  context: RuntimeFileOperationArgs,
  absolutePath: string,
  access?: LocalFileAccess,
  /** A user act; may start a stopped WSL distro. Local stats only. */
  options: { wakeWslDistro?: boolean; requireWorkspaceContainment?: boolean } = {}
): Promise<{
  size: number
  isDirectory: boolean
  isFile?: boolean
  isInsideWorkspace?: boolean
  workspaceProofStatus?: WorkspaceContainmentStatus | 'unsupported'
  mtime: number
}> {
  const remoteArgs = getRemoteFileArgs(context, absolutePath)
  if (!remoteArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    const workspaceProof =
      options.requireWorkspaceContainment && context.worktreeId && context.worktreePath
        ? {
            workspaceId: context.worktreeId,
            executionHostId: getExpectedExecutionHostId(context),
            expectedRootPath: context.worktreePath,
            expectedFilePath: absolutePath
          }
        : undefined
    const stat = await window.api.fs.stat({
      filePath: absolutePath,
      connectionId: context.connectionId,
      ...localAccess(context.connectionId, access),
      ...(workspaceProof ? { workspaceId: context.worktreeId!, workspaceProof } : {}),
      ...(options.wakeWslDistro && !context.connectionId ? { wakeWslDistro: true } : {})
    })
    if (!options.requireWorkspaceContainment) {
      return stat
    }
    if (stat.workspaceProofStatus === 'stale') {
      return { ...stat, isInsideWorkspace: false }
    }
    if (stat.workspaceProofStatus === 'verified') {
      return stat
    }
    const { isInsideWorkspace: _unverified, ...unverified } = stat
    return {
      ...unverified,
      workspaceProofStatus: workspaceProof
        ? stat.workspaceProofStatus === 'unproven'
          ? 'unproven'
          : 'unsupported'
        : 'unproven'
    }
  }
  const containmentPaths = options.requireWorkspaceContainment
    ? getRemoteWorkspaceContainmentPaths(context, remoteArgs, absolutePath)
    : null
  const workspaceProof = containmentPaths
    ? {
        workspaceId: remoteArgs.worktreeId,
        executionHostId: getExpectedExecutionHostId(context),
        ...containmentPaths
      }
    : undefined
  const stat = await callRuntimeRpc<{
    size: number
    isDirectory: boolean
    isFile?: boolean
    isInsideWorkspace?: boolean
    mtime: number
    workspaceProofStatus?: WorkspaceContainmentStatus
    verifiedWorkspace?: {
      workspaceId: string
      executionHostId: string
      expectedRootPath?: string
      expectedFilePath?: string
    }
  }>(
    remoteArgs.target,
    'files.stat',
    {
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath,
      ...(options.requireWorkspaceContainment ? { verifyWorkspaceContainment: true } : {}),
      ...(workspaceProof ? { workspaceProof } : {})
    },
    { timeoutMs: 15_000 }
  )
  const { verifiedWorkspace, ...result } = stat
  if (!options.requireWorkspaceContainment) {
    return result
  }
  if (!workspaceProof || stat.workspaceProofStatus === 'unproven') {
    const { isInsideWorkspace: _unverified, ...unverified } = result
    return { ...unverified, workspaceProofStatus: 'unproven' }
  }
  if (stat.workspaceProofStatus === 'stale') {
    return { ...result, isInsideWorkspace: false, workspaceProofStatus: 'stale' }
  }
  const verifiedEchoMatches =
    verifiedWorkspace?.workspaceId === workspaceProof.workspaceId &&
    verifiedWorkspace.executionHostId === workspaceProof.executionHostId &&
    verifiedWorkspace.expectedRootPath !== undefined &&
    verifiedWorkspace.expectedFilePath !== undefined &&
    areRuntimePathsIdenticalForWorkspaceProof(
      verifiedWorkspace.expectedRootPath,
      workspaceProof.expectedRootPath
    ) &&
    areRuntimePathsIdenticalForWorkspaceProof(
      verifiedWorkspace.expectedFilePath,
      workspaceProof.expectedFilePath
    )
  if (stat.workspaceProofStatus === 'verified' && verifiedEchoMatches) {
    return { ...result, workspaceProofStatus: 'verified' }
  }
  if (stat.workspaceProofStatus === undefined && verifiedWorkspace === undefined) {
    const { isInsideWorkspace: _unverified, ...unverified } = result
    return { ...unverified, workspaceProofStatus: 'unsupported' }
  }
  return { ...result, isInsideWorkspace: false, workspaceProofStatus: 'stale' }
}

export function isMissingRuntimePathError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return (
    message.includes('enoent') ||
    message.includes('not found') ||
    message.includes('no such file') ||
    // Old hosts’ full ENOTDIR errno means absence like ENOENT; do not mistake a filename beginning enotdir for an error.
    message.includes('enotdir: not a directory')
  )
}

export async function runtimePathExists(
  context: RuntimeFileOperationArgs,
  absolutePath: string,
  expectedEnvironmentPairingRevision?: number
): Promise<boolean> {
  const remoteArgs = getRemoteFileArgs(context, absolutePath)
  if (!remoteArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    return window.api.fs.pathExists({
      filePath: absolutePath,
      connectionId: context.connectionId
    })
  }

  try {
    await callRuntimeRpc(
      remoteArgs.target,
      'files.stat',
      { worktree: remoteArgs.worktreeSelector, relativePath: remoteArgs.relativePath },
      { timeoutMs: 15_000, expectedEnvironmentPairingRevision }
    )
    return true
  } catch (err) {
    if (isMissingRuntimePathError(err)) {
      return false
    }
    throw err
  }
}
