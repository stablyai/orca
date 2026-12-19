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
import type { RuntimeNavigationTarget } from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import { joinWorktreeRelativePath } from './paths/runtime-relative-paths'
import { stat } from 'node:fs/promises'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { isPathOutsideAllowedDirectoriesError } from '../../../shared/file-access/local-file-access'
import { NOT_A_REGULAR_FILE_MESSAGE } from '../../filesystem/local-file-io/local-regular-file-read'
import { resolveUserNamedLocalPath } from '../../ipc/filesystem/access/local-file-access-resolution'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  requireRuntimeFileProvider,
  requireRuntimeReadFileProvider,
  resolveFileExplorerPath,
  resolveFileExplorerPaths,
  runtimeFileRouteForTarget,
  type ResolvedRuntimeFileTarget
} from './file-target'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { FileStat } from '../../providers/filesystem/provider-contract'
import { assertRuntimeReadWslDistroRunning } from '../integrations/git/runtime-wsl-background-read-gate'

type RuntimeFileAccessHost = Pick<
  RuntimeFileCommandHost,
  'requireStore' | 'resolveRuntimeFileTarget' | 'openFile' | 'openDiff'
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
    allowTaskFolderMembers = false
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
    const tabRelativePath = await this.resolveOpenTabRelativePath(filePath, relativePath, target)
    await this.host.openFile(
      worktree.id,
      filePath,
      tabRelativePath,
      runtimeOwnerForTarget(target),
      navigation,
      ...(position ? [position] : [])
    )
    return { worktree: worktree.id, relativePath, kind, opened: true }
  }

  /**
   * A path the user named may cross a worktree symlink that resolves outside; the app's clicked links
   * then keep the absolute path so the tab is user-named. Mirror that instead of refusing the open.
   */
  private async resolveOpenTabRelativePath(
    filePath: string,
    relativePath: string,
    target: ResolvedRuntimeFileTarget
  ): Promise<string> {
    try {
      await this.assertOpenTargetIsFile(filePath, target)
      return relativePath
    } catch (error) {
      if (!isPathOutsideAllowedDirectoriesError(error)) {
        throw error
      }
    }
    await this.assertUserNamedRegularFile(filePath)
    return filePath
  }

  /** The user-named checks alone, then an async regular-file stat: the root guard already refused this path. */
  private async assertUserNamedRegularFile(filePath: string): Promise<void> {
    const userNamedPath = resolveUserNamedLocalPath(filePath, this.host.requireStore())
    if (!(await stat(windowsFsPath(userNamedPath))).isFile()) {
      throw new Error(NOT_A_REGULAR_FILE_MESSAGE)
    }
  }

  private async assertOpenTargetIsFile(
    filePath: string,
    target: { executionHostId: ExecutionHostId }
  ): Promise<void> {
    let stats: FileStat
    try {
      stats = await requireRuntimeFileProvider(target, this.host).stat(filePath)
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
    relativePath: string,
    staged: boolean,
    navigation?: RuntimeNavigationTarget,
    oldPath?: string,
    allowTaskFolderMembers = false
  ): Promise<RuntimeFileOpenResult> {
    const target = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    const { worktree } = target
    if (!isSafeMobileRelativePath(relativePath)) {
      throw new Error('invalid_relative_path')
    }
    if (oldPath !== undefined && !isSafeMobileRelativePath(oldPath)) {
      throw new Error('invalid_relative_path')
    }
    const kind = isMobileBinaryPath(relativePath)
      ? 'binary'
      : isMobileMarkdownPath(relativePath)
        ? 'markdown'
        : 'text'
    const filePath = editorFilePath(worktree, relativePath, allowTaskFolderMembers)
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
    // Link checks on render and retry timers: never start a stopped WSL distro (E9).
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
    // Link checks on render and retry timers: never start a stopped WSL distro (E9).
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
      ...(fileStat.ctimeMs === undefined ? {} : { ctime: fileStat.ctimeMs })
    }
  }
}

function runtimeOwnerForTarget(target: { executionHostId: ExecutionHostId }): string | null {
  const host = parseExecutionHostId(target.executionHostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}
