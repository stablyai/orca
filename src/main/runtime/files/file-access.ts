import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import type {
  RuntimeFileOpenPosition,
  RuntimeFileOpenResult
} from '../../../shared/file-access/runtime-editor-file-open'
import { listFilesystemMarkdownDocuments } from '../../providers/filesystem/markdown-listing'
import type { MarkdownDocument } from '../../../shared/file-listing/file-document'
import type { PathStat } from '../../../shared/file-access/path-stat'
import {
  validatePathExistenceBatch,
  type PathExistenceResult
} from '../../../shared/file-access/path-existence-batch'
import { readHostFilePathsExistence, readRuntimeFilePathExistence } from './file-path-existence'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE } from '../../../shared/terminal/runtime-terminal-file-path'
import {
  isMobileBinaryPath,
  isMobileMarkdownPath,
  isSafeMobileRelativePath,
  isMobilePreviewableImagePath
} from './mobile-file-kind'
import { findTaskFolderGitMemberForPath } from '../../../shared/project/task-folder/task-folder-git-member-path'
import type { Worktree } from '../../../shared/worktree/types'
import type { RuntimeFileCommandHost } from './file-command-host'
import { hasDiffAtPath, readTrackedDiffPath } from './tracked-diff-path'
import type { RuntimeNavigationTarget } from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import { joinWorktreeRelativePath } from '../../filesystem/runtime-relative-paths'
import {
  isENOENT,
  isPathAbsentError
} from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  requireRuntimeFileProvider,
  requireRuntimeReadFileProvider,
  resolveFileExplorerPath,
  resolveFileExplorerPaths,
  runtimeFileRouteForTarget
} from './file-target'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { FileStat } from '../../providers/filesystem/provider-contract'
import { assertRuntimeReadWslDistroRunning } from '../integrations/git/runtime-wsl-background-read-gate'

type RuntimeFileAccessHost = Pick<
  RuntimeFileCommandHost,
  'requireStore' | 'resolveRuntimeFileTarget' | 'resolveRuntimeGitTarget' | 'openFile' | 'openDiff'
>

// Keep existing anchor-relative callers working while accepting member-qualified task paths.
function editorFilePath(
  worktree: Worktree,
  relativePath: string,
  allowTaskFolderMembers: boolean
): string {
  if (allowTaskFolderMembers && worktree.taskFolderRoot) {
    const candidate = joinWorktreeRelativePath(worktree.taskFolderRoot, relativePath)
    if (findTaskFolderGitMemberForPath(worktree.taskFolderMembers, candidate)) {
      return candidate
    }
  }
  return joinWorktreeRelativePath(worktree.path, relativePath)
}

export class RuntimeFileAccess {
  constructor(private readonly host: RuntimeFileAccessHost) {}

  async openMobileFile(
    worktreeSelector: string,
    relativePath: string,
    navigation?: RuntimeNavigationTarget,
    position?: RuntimeFileOpenPosition,
    allowTaskFolderMembers = false,
    preview = false
  ): Promise<RuntimeFileOpenResult> {
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    if (!isSafeMobileRelativePath(relativePath)) {
      throw new Error('invalid_relative_path')
    }
    const kind = isMobilePreviewableImagePath(relativePath)
      ? 'image'
      : isMobileBinaryPath(relativePath)
        ? 'binary'
        : isMobileMarkdownPath(relativePath)
          ? 'markdown'
          : 'text'
    // File kind does not limit the desktop editor: binaries such as PDFs can open too.
    const filePath = editorFilePath(worktree, relativePath, allowTaskFolderMembers)
    // Reject missing paths/directories before clients treat opened:true as success.
    await this.assertOpenTargetIsFile(filePath, target)
    // Other kinds have no preview, so they open as source like an unflagged open.
    const openPreview = preview && (kind === 'markdown' || isHtmlFilePath(relativePath))
    const trailing: [RuntimeFileOpenPosition?, boolean?] = openPreview
      ? [position, true]
      : position
        ? [position]
        : []
    await this.host.openFile(
      worktree.id,
      filePath,
      relativePath,
      runtimeOwnerForTarget(target),
      navigation,
      ...trailing
    )
    return { worktree: worktree.id, relativePath, kind, opened: true }
  }

  private async assertOpenTargetIsFile(
    filePath: string,
    target: { executionHostId: ExecutionHostId }
  ): Promise<void> {
    let stats: FileStat
    try {
      stats = await requireRuntimeReadFileProvider(target, this.host).stat(filePath)
    } catch (error) {
      if (isENOENT(error)) {
        throw new Error(`ENOENT: no such file or directory, open '${filePath}'`)
      }
      throw error
    }
    if (stats.type === 'directory') {
      throw new Error(`EISDIR: illegal operation on a directory, open '${filePath}'`)
    }
  }

  async openMobileDiff(
    worktreeSelector: string,
    requestedPath: string,
    staged: boolean,
    navigation?: RuntimeNavigationTarget,
    oldPath?: string,
    allowTaskFolderMembers = false,
    matchTrackedLetterCase = false
  ): Promise<RuntimeFileOpenResult> {
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    if (!isSafeMobileRelativePath(requestedPath)) {
      throw new Error('invalid_relative_path')
    }
    if (oldPath !== undefined && !isSafeMobileRelativePath(oldPath)) {
      throw new Error('invalid_relative_path')
    }
    // A staged read finds the tracked spelling itself, and only when both sides are missing.
    const relativePath =
      matchTrackedLetterCase && !staged
        ? await readTrackedDiffPath(
            this.host,
            worktreeSelector,
            editorFilePath(worktree, requestedPath, allowTaskFolderMembers),
            requestedPath
          )
        : requestedPath
    const kind = isMobileBinaryPath(relativePath)
      ? 'binary'
      : isMobileMarkdownPath(relativePath)
        ? 'markdown'
        : 'text'
    const filePath = editorFilePath(worktree, relativePath, allowTaskFolderMembers)
    await this.assertDiffTargetExists(worktreeSelector, filePath, relativePath, target)
    await this.host.openDiff(
      worktree.id,
      filePath,
      relativePath,
      staged,
      runtimeOwnerForTarget(target),
      navigation,
      ...(oldPath ? ([oldPath] as const) : [])
    )
    return { worktree: worktree.id, relativePath, kind, opened: true }
  }

  // A deleted file still has a diff, so only a path Git reports no change for is missing.
  private async assertDiffTargetExists(
    worktreeSelector: string,
    filePath: string,
    relativePath: string,
    target: { executionHostId: ExecutionHostId }
  ): Promise<void> {
    try {
      await requireRuntimeReadFileProvider(target, this.host).stat(filePath)
    } catch (error) {
      if (
        isPathAbsentError(error) &&
        !(await hasDiffAtPath(this.host, worktreeSelector, filePath, relativePath))
      ) {
        throw new Error(`ENOENT: no such file or directory, open '${filePath}'`)
      }
    }
  }

  async listRuntimeMarkdownDocuments(worktreeSelector: string): Promise<MarkdownDocument[]> {
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    return listFilesystemMarkdownDocuments(
      requireRuntimeFileProvider(target, this.host),
      target.worktree.path
    )
  }

  async pathsExistRuntimeFiles(
    worktreeSelector: string,
    relativePaths: string[],
    options: { allowProjectFolderLinks?: boolean } = {}
  ): Promise<PathExistenceResult[]> {
    validatePathExistenceBatch(relativePaths)
    const targets = await resolveFileExplorerPaths(this.host, worktreeSelector, relativePaths)
    // Link checks on render and retry timers: never start a stopped WSL distro.
    if (targets[0]) {
      await assertRuntimeReadWslDistroRunning(targets[0])
    }
    return readRuntimeFilePathExistence(targets, this.host, options)
  }

  async hostPathsExistRuntimeFiles(
    worktreeSelector: string,
    paths: string[],
    options: { filesOnly?: boolean } = {}
  ): Promise<PathExistenceResult[]> {
    validatePathExistenceBatch(paths)
    this.host.requireStore()
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    if (runtimeFileRouteForTarget(target).kind === 'ssh') {
      throw new Error(SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE)
    }
    if (paths.length === 0) {
      return []
    }
    const wsl = parseWslPath(target.worktree.path)
    // Link checks on render and retry timers: never start a stopped WSL distro.
    if (wsl) {
      await assertRuntimeReadWslDistroRunning(target)
    }
    return readHostFilePathsExistence(paths, {
      worktreePath: target.worktree.path,
      wslDistro: wsl?.distro ?? null,
      filesOnly: options.filesOnly === true
    })
  }

  async statRuntimeFile(
    worktreeSelector: string,
    relativePath: string,
    options: { allowProjectFolderLinks?: boolean } = {}
  ): Promise<PathStat & { ctime?: number }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    const fileStat = await requireRuntimeReadFileProvider(target, this.host, options).stat(
      target.path
    )
    return {
      size: fileStat.size,
      isDirectory: fileStat.type === 'directory',
      mtime: fileStat.mtime,
      mode: fileStat.mode,
      ...(fileStat.ctimeMs === undefined
        ? {}
        : ({ ctime: fileStat.ctimeMs } satisfies AddedReplyField<
            RpcResultByMethod['files.stat'],
            'ctime'
          >))
    }
  }
}

function runtimeOwnerForTarget(target: { executionHostId: ExecutionHostId }): string | null {
  const host = parseExecutionHostId(target.executionHostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}
