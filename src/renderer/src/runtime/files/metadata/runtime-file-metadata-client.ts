import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { MarkdownDocument } from '../../../../../shared/file-listing/file-document'
import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import {
  assertLocalFilesystemFallbackAllowed,
  getRemoteFileArgs,
  localAccess
} from '../runtime-file-routing'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import type { PathStat } from '../../../../../shared/file-access/path-stat'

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
  options: { wakeWslDistro?: boolean; beforeSend?: () => void } = {}
): Promise<PathStat> {
  const remoteArgs = getRemoteFileArgs(context, absolutePath)
  if (!remoteArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    return window.api.fs.stat({
      filePath: absolutePath,
      connectionId: context.connectionId,
      ...localAccess(context.connectionId, access),
      ...(options.wakeWslDistro && !context.connectionId ? { wakeWslDistro: true } : {})
    })
  }
  return callRuntimeRpc<PathStat>(
    remoteArgs.target,
    'files.stat',
    { worktree: remoteArgs.worktreeSelector, relativePath: remoteArgs.relativePath },
    {
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
      beforeSend: options.beforeSend
    }
  )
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
  expectedEnvironmentPairingRevision = context.expectedEnvironmentPairingRevision,
  beforeSend?: () => void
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
      { timeoutMs: 15_000, expectedEnvironmentPairingRevision, beforeSend }
    )
    return true
  } catch (err) {
    if (isMissingRuntimePathError(err)) {
      return false
    }
    throw err
  }
}
