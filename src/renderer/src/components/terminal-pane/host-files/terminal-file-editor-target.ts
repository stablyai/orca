import { findWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import { toWorktreeRelativePath } from '#shared/terminal/links/terminal-links'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorBufferPathKey } from '@/store/slices/editor/buffers/editor-buffer-identity'
import { matchesWindowsPathSpelling } from '@/store/slices/editor/file-ids/windows-editor-path-aliases'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId,
  getConnectionExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { TerminalFileContext } from './terminal-file-path-mapping'

type LinkedFileEditorTarget = {
  worktreeId: string
  executionHostId: ExecutionHostId
  relativePath: string
}

function sameExecutionHost(left: ExecutionHostId, right: ExecutionHostId): boolean {
  return left === right || canonicalExecutionHostId(left) === canonicalExecutionHostId(right)
}

function openFileMatchesExecutionHost(
  openFile: OpenFile,
  executionHostId: ExecutionHostId
): boolean {
  const sshTargetId = openFile.externalSshTargetId?.trim()
  const explicitHost =
    openFile.operationProvenance?.generation.route.executionHostId ??
    openFile.sourceControlOwnerHostId ??
    (sshTargetId ? toSshExecutionHostId(sshTargetId) : undefined)
  if (explicitHost) {
    return sameExecutionHost(explicitHost, executionHostId)
  }
  const openRuntimeId = openFile.runtimeEnvironmentId?.trim() || null
  if (openRuntimeId) {
    return sameExecutionHost(toRuntimeExecutionHostId(openRuntimeId), executionHostId)
  }
  // Why: an explicit `null` marks a local/SSH tab, never a paired runtime tab.
  return !(openFile.runtimeEnvironmentId === null && executionHostId.startsWith('runtime:'))
}

const NOT_LOCAL_WINDOWS = (): boolean => false

function collectOpenSiblingWorkspaceIds(
  openFiles: readonly OpenFile[],
  filePath: string,
  worktreeId: string,
  executionHostId: ExecutionHostId,
  foldUnicode: boolean
): Set<string> | null {
  let workspaceIds: Set<string> | null = null
  const isWindowsPath = isWindowsAbsolutePathLike(filePath)
  let windowsFileKey: string | undefined
  let foldedPath: string | undefined
  for (const openFile of openFiles) {
    if (
      openFile.worktreeId === worktreeId ||
      (openFile.mode !== 'edit' && openFile.mode !== 'markdown-preview')
    ) {
      continue
    }
    const pathMatches =
      openFile.filePath === filePath ||
      (isWindowsPath &&
        !openFile.terminalArtifactGrantId &&
        isWindowsAbsolutePathLike(openFile.filePath) &&
        matchesWindowsPathSpelling(
          openFile.filePath,
          filePath,
          NOT_LOCAL_WINDOWS,
          (windowsFileKey ??= editorBufferPathKey(filePath, true))
        )) ||
      (foldUnicode &&
        openFile.filePath.normalize('NFC') === (foldedPath ??= filePath.normalize('NFC')))
    if (!pathMatches || !openFileMatchesExecutionHost(openFile, executionHostId)) {
      continue
    }
    workspaceIds ??= new Set()
    workspaceIds.add(openFile.worktreeId)
  }
  return workspaceIds
}

/** The workspace, host and path an editor tab for a linked file opens under. */
export function resolveLinkedFileEditorTarget(args: {
  filePath: string
  worktreeId: string
  worktreePath: string
  fileContext: TerminalFileContext
  sourceRuntimeOwnerId: string | null | undefined
  hostExecutionHostId: ExecutionHostId | undefined
  granted: boolean
  escapesWorktree: boolean
  confined?: boolean
  explicitSourceGroup?: boolean
}): LinkedFileEditorTarget {
  const { filePath, worktreeId, worktreePath, fileContext } = args
  const runtimeOwnerId = runtimeTargetEnvironmentId(fileContext.target) ?? args.sourceRuntimeOwnerId
  const executionHostId =
    args.hostExecutionHostId ??
    (runtimeOwnerId
      ? toRuntimeExecutionHostId(runtimeOwnerId)
      : getConnectionExecutionHostId(fileContext.connectionId))
  const foldUnicode = worktreePath
    ? worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath)
    : false
  const maybeRelative = worktreePath
    ? toWorktreeRelativePath(filePath, worktreePath, { foldUnicode })
    : null
  if (
    !args.confined &&
    (!args.explicitSourceGroup || maybeRelative === null) &&
    !args.granted &&
    !args.escapesWorktree &&
    !isFloatingWorkspaceId(worktreeId) &&
    // Why: a local file opens in the workspace it was clicked in, even if another holds it open;
    // owner-scoped tab ids keep both tabs, and the editor reads local absolute paths directly.
    executionHostId !== LOCAL_EXECUTION_HOST_ID
  ) {
    const store = useAppStore.getState()
    const openSiblingWorkspaceIds = collectOpenSiblingWorkspaceIds(
      store.openFiles,
      filePath,
      worktreeId,
      executionHostId,
      foldUnicode
    )
    if (openSiblingWorkspaceIds) {
      // Why: check before the current-worktree fallback so nested folder workspaces beat an ancestor root.
      const siblingRoute = findWorkspaceFileRoute(
        store,
        executionHostId,
        filePath,
        (candidateWorkspaceId) =>
          candidateWorkspaceId === worktreeId || openSiblingWorkspaceIds.has(candidateWorkspaceId)
      )
      if (
        siblingRoute &&
        siblingRoute.worktreeId !== worktreeId &&
        (maybeRelative === null || siblingRoute.relativePath.length < maybeRelative.length)
      ) {
        return siblingRoute
      }
    }
  }
  if (maybeRelative !== null) {
    // Keep out-of-project absolute paths so restored tabs still name the user’s external file instead of refusing it as a project file.
    const relativePath =
      maybeRelative.length > 0 && !args.escapesWorktree ? maybeRelative : filePath
    return { worktreeId, executionHostId, relativePath }
  }
  return { worktreeId, executionHostId, relativePath: filePath }
}
