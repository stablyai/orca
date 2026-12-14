import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot,
  normalizeRelativePath
} from '../../../../shared/file-access/cross-platform-path'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeWorktreeSelector } from '../rpc/targets/runtime-worktree-selector'
import type { RuntimeFileOperationArgs } from './runtime-file-client-types'
import { chatScratchFileAddress } from './addressing/runtime-chat-scratch-file-address'
import type { LocalFileAccess } from '../../../../shared/file-access/local-file-access'

// Why local only: an SSH read is the remote host's to check, and its relay never sees this field.
export function localAccess(
  connectionId: string | undefined,
  access: LocalFileAccess | undefined
): { access?: LocalFileAccess } {
  return access && !connectionId ? { access } : {}
}

export function assertExternalSshReadOwnership(
  target: RuntimeClientTarget,
  connectionId: string | undefined,
  expectedExternalSshTargetId: string | undefined
): void {
  const expectedTargetId = expectedExternalSshTargetId?.trim()
  if (expectedTargetId && (target.kind === 'environment' || connectionId !== expectedTargetId)) {
    throw new Error('External SSH files are not available after the workspace host changes.')
  }
}

export function withSshMutationExpectation<T extends object>(
  context: RuntimeFileOperationArgs,
  params: T
): T & {
  expectedExecutionHostId: 'local' | `ssh:${string}`
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
} {
  return {
    ...params,
    expectedExecutionHostId: getExpectedExecutionHostId(context),
    ...(context.expectedSshTargetId === undefined
      ? {}
      : { expectedSshTargetId: context.expectedSshTargetId }),
    ...(context.expectedSshConnectionGeneration === undefined
      ? {}
      : { expectedSshConnectionGeneration: context.expectedSshConnectionGeneration })
  }
}

export function getExpectedExecutionHostId(
  context: RuntimeFileOperationArgs
): 'local' | `ssh:${string}` {
  const sshTargetId = context.expectedSshTargetId ?? context.connectionId
  return (
    context.expectedExecutionHostId ??
    (sshTargetId ? `ssh:${encodeURIComponent(sshTargetId)}` : 'local')
  )
}

export function getRuntimeFileReadScope(
  target: RuntimeClientTarget,
  connectionId: string | undefined
): string | undefined {
  return target.kind === 'environment' ? `runtime:${target.environmentId}` : connectionId
}

export function isRemoteRuntimeFileOperation(
  context: RuntimeFileOperationArgs,
  path: string
): boolean {
  return getRemoteFileArgs(context, path) !== null
}

export function canReadRelativeRuntimeFile(
  relativePath: string | undefined
): relativePath is string {
  return Boolean(relativePath && relativePath.trim() && !isAbsolutePathLike(relativePath))
}

/** A workspace file by its relative path, else a chat's scratch file by its absolute path. */
export function workspaceOrScratchFileAddress(
  worktreeId: string,
  relativePath: string | undefined,
  filePath: string
): { worktreeSelector: string; relativePath: string } | null {
  if (canReadRelativeRuntimeFile(relativePath)) {
    return { worktreeSelector: toRuntimeWorktreeSelector(worktreeId), relativePath }
  }
  return chatScratchFileAddress(filePath)
}

function isAbsolutePathLike(value: string): boolean {
  return value.startsWith('/') || isWindowsAbsolutePathLike(value)
}

export function getRemoteFileArgs(
  context: RuntimeFileOperationArgs,
  absolutePath: string
): {
  target: RuntimeClientTarget & { kind: 'environment' }
  worktreeId: string
  worktreeSelector: string
  relativePath: string
} | null {
  const target = context.target
  if (target.kind !== 'environment' || !context.worktreeId) {
    return null
  }
  const relativePath = getRelativePathInsideWorktree(context.worktreePath, absolutePath)
  // Outside every workspace, a chat's scratch file is addressed by its folder on the host.
  const address =
    relativePath === null
      ? chatScratchFileAddress(absolutePath)
      : { worktreeSelector: toRuntimeWorktreeSelector(context.worktreeId), relativePath }
  if (!address) {
    return null
  }
  return {
    target,
    worktreeId: context.worktreeId,
    worktreeSelector: address.worktreeSelector,
    relativePath: address.relativePath
  }
}

export function getRemoteWorkspaceContainmentPaths(
  context: RuntimeFileOperationArgs,
  remoteArgs: { worktreeId: string; worktreeSelector: string },
  absolutePath: string
): { expectedRootPath: string; expectedFilePath: string } | null {
  const expectedRootPath = context.worktreePath
  if (
    !expectedRootPath ||
    remoteArgs.worktreeSelector !== toRuntimeWorktreeSelector(remoteArgs.worktreeId) ||
    getRelativePathInsideWorktree(expectedRootPath, absolutePath) === null
  ) {
    return null
  }
  return { expectedRootPath, expectedFilePath: absolutePath }
}

export function hasRemoteRuntimeOwner(context: RuntimeFileOperationArgs): boolean {
  return context.target.kind === 'environment' && Boolean(context.worktreeId)
}

export function assertLocalFilesystemFallbackAllowed(context: RuntimeFileOperationArgs): void {
  if (hasRemoteRuntimeOwner(context)) {
    throw new Error('Remote file is outside the owning runtime worktree')
  }
}

export function getRelativePathInsideWorktree(
  worktreePath: string | null | undefined,
  absolutePath: string
): string | null {
  if (!worktreePath) {
    return null
  }
  return relativePathInsideRoot(worktreePath, absolutePath)
}

export function joinRuntimeRelativePath(basePath: string, relativePath: string): string {
  const normalizedBase = normalizeRelativePath(basePath)
  const normalizedRelative = normalizeRelativePath(relativePath)
  if (!normalizedBase) {
    return normalizedRelative
  }
  if (!normalizedRelative) {
    return normalizedBase
  }
  return `${normalizedBase}/${normalizedRelative}`
}
