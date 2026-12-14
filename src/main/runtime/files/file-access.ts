import type {
  RuntimeFileOpenPosition,
  RuntimeFileOpenResult
} from '../../../shared/file-access/runtime-editor-file-open'
import { listFilesystemMarkdownDocuments } from '../../providers/filesystem/markdown-listing'
import type { MarkdownDocument } from '../../../shared/file-listing/file-document'
import { areRuntimePathsIdenticalForWorkspaceProof } from '../../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  validatePathExistenceBatch,
  type PathExistenceResult
} from '../../../shared/file-access/path-existence-batch'
import { readRuntimeFilePathExistence } from './file-path-existence'
import {
  isMobileBinaryPath,
  isMobileMarkdownPath,
  isSafeMobileRelativePath,
  isMobilePreviewableImagePath
} from './mobile-file-kind'
import type { RuntimeFileCommandHost } from './file-command-host'
import type { RuntimeNavigationTarget } from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import { joinWorktreeRelativePath } from './paths/runtime-relative-paths'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  hasPositiveRegularFileMetadata,
  isCanonicalFileOwnedByWorkspace,
  isUnrelatedWslWorkspaceRoot,
  type WorkspaceFileRoot
} from '../../filesystem/local-file-io/workspace-file-proof'
import { getRegisteredWorktreeRootPaths } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'
import {
  requireRuntimeFileProvider,
  resolveFileExplorerPath,
  resolveFileExplorerPaths
} from './file-target'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { FileStat } from '../../providers/filesystem/provider-contract'
import { assertRuntimeReadWslDistroRunning } from '../integrations/git/runtime-wsl-background-read-gate'
import type {
  WorkspaceContainmentProof,
  WorkspaceContainmentStatus
} from '../../../shared/rpc-contract/filesystem/files-params'

type RuntimeFileAccessHost = Pick<
  RuntimeFileCommandHost,
  'requireStore' | 'resolveRuntimeFileTarget' | 'openFile' | 'openDiff'
>

export class RuntimeFileAccess {
  constructor(private readonly host: RuntimeFileAccessHost) {}

  async openMobileFile(
    worktreeSelector: string,
    relativePath: string,
    navigation?: RuntimeNavigationTarget,
    position?: RuntimeFileOpenPosition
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
    const filePath = joinWorktreeRelativePath(worktree.path, relativePath)
    // Reject missing paths/directories before clients treat opened:true as success.
    await this.assertOpenTargetIsFile(filePath, target)
    await this.host.openFile(
      worktree.id,
      filePath,
      relativePath,
      runtimeOwnerForTarget(target),
      navigation,
      ...(position ? [position] : [])
    )
    return { worktree: worktree.id, relativePath, kind, opened: true }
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
    oldPath?: string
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
    const filePath = joinWorktreeRelativePath(worktree.path, relativePath)
    this.host.openDiff(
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
    relativePaths: string[]
  ): Promise<PathExistenceResult[]> {
    validatePathExistenceBatch(relativePaths)
    const targets = await resolveFileExplorerPaths(this.host, worktreeSelector, relativePaths)
    // Link checks on render and retry timers: never start a stopped WSL distro (E9).
    if (targets[0]) {
      await assertRuntimeReadWslDistroRunning(targets[0])
    }
    return readRuntimeFilePathExistence(targets, this.host)
  }

  async statRuntimeFile(
    worktreeSelector: string,
    relativePath: string,
    verifyWorkspaceContainment = false,
    workspaceProof?: WorkspaceContainmentProof
  ): Promise<{
    size: number
    isDirectory: boolean
    isFile?: boolean
    isInsideWorkspace?: boolean
    verifiedWorkspace?: WorkspaceContainmentProof
    workspaceProofStatus?: WorkspaceContainmentStatus
    mtime: number
    ctime?: number
  }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    const provider = requireRuntimeFileProvider(target, this.host)
    const workspaceProofMatchesTarget =
      verifyWorkspaceContainment &&
      workspaceProof !== undefined &&
      workspaceProof.workspaceId === worktreeIdFromSelector(worktreeSelector) &&
      workspaceProof.workspaceId === target.worktree.id &&
      workspaceProof.executionHostId === target.executionHostId &&
      workspaceProof.expectedRootPath !== undefined &&
      workspaceProof.expectedFilePath !== undefined &&
      areRuntimePathsIdenticalForWorkspaceProof(
        workspaceProof.expectedRootPath,
        target.worktree.path
      ) &&
      areRuntimePathsIdenticalForWorkspaceProof(workspaceProof.expectedFilePath, target.path) &&
      (!target.worktree.hostId || target.worktree.hostId === target.executionHostId)
    if (verifyWorkspaceContainment && workspaceProof && !workspaceProofMatchesTarget) {
      return {
        size: 0,
        isDirectory: false,
        isFile: false,
        isInsideWorkspace: false,
        workspaceProofStatus: 'stale',
        mtime: 0
      }
    }
    const fileStat = await provider.stat(target.path)
    let isInsideWorkspace: boolean | undefined
    let verifiedWorkspace: WorkspaceContainmentProof | undefined
    let workspaceProofStatus: WorkspaceContainmentStatus | undefined
    if (verifyWorkspaceContainment) {
      isInsideWorkspace = false
      if (!workspaceProof) {
        workspaceProofStatus = 'unproven'
      } else if (workspaceProofMatchesTarget) {
        verifiedWorkspace = workspaceProof
        workspaceProofStatus = 'verified'
      } else {
        workspaceProofStatus = 'stale'
      }
      if (
        verifiedWorkspace &&
        fileStat.type === 'file' &&
        hasPositiveRegularFileMetadata({ isDirectory: false, isFile: fileStat.isFile }) &&
        (!target.worktree.hostId || target.worktree.hostId === target.executionHostId)
      ) {
        try {
          const rootStat = await provider.stat(target.worktree.path)
          if (rootStat.type === 'directory') {
            const store = this.host.requireStore()
            const otherWorkspaceRoots: WorkspaceFileRoot[] = []
            for (const folder of store.getFolderWorkspaces?.() ?? []) {
              const group = store
                .getProjectGroups?.()
                ?.find((candidate) => candidate.id === folder.projectGroupId)
              const hostId =
                folder.executionHostId ??
                group?.executionHostId ??
                getConnectionExecutionHostId(folder.connectionId ?? group?.connectionId)
              if (
                hostId !== LOCAL_EXECUTION_HOST_ID ||
                Boolean(folder.connectionId?.trim() || group?.connectionId?.trim()) ||
                isUnrelatedWslWorkspaceRoot(folder.folderPath, target.worktree.path, target.path)
              ) {
                continue
              }
              const root = await resolveRuntimeAuthorizedPath(folder.folderPath, store).catch(
                () => null
              )
              if (root) {
                otherWorkspaceRoots.push({
                  workspaceId: folderWorkspaceKey(folder.id),
                  executionHostId: hostId,
                  rootPath: root
                })
              }
            }
            for (const workspace of await getRegisteredWorktreeRootPaths(store)) {
              otherWorkspaceRoots.push(workspace)
            }
            isInsideWorkspace = await isCanonicalFileOwnedByWorkspace(
              target.path,
              {
                workspaceId: target.worktree.id,
                executionHostId: target.executionHostId,
                rootPath: target.worktree.path
              },
              otherWorkspaceRoots
            )
          }
        } catch {
          isInsideWorkspace = false
        }
      }
    }
    return {
      size: fileStat.size,
      isDirectory: fileStat.type === 'directory',
      ...(fileStat.isFile === undefined ? {} : { isFile: fileStat.isFile }),
      ...(isInsideWorkspace === undefined ? {} : { isInsideWorkspace }),
      ...(verifiedWorkspace ? { verifiedWorkspace } : {}),
      ...(workspaceProofStatus ? { workspaceProofStatus } : {}),
      mtime: fileStat.mtime,
      ...(fileStat.ctimeMs === undefined ? {} : { ctime: fileStat.ctimeMs })
    }
  }
}

function runtimeOwnerForTarget(target: { executionHostId: ExecutionHostId }): string | null {
  const host = parseExecutionHostId(target.executionHostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

function worktreeIdFromSelector(worktreeSelector: string): string | null {
  const selector = worktreeSelector.trim()
  return selector.startsWith('id:') ? selector.slice('id:'.length) || null : null
}
