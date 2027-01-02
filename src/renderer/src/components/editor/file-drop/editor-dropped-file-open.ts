import { toast } from 'sonner'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { toWorktreeRelativePath } from '#shared/terminal/links/terminal-links'
import { useAppStore } from '@/store/index'
import { selectFileListWorktree } from '@/store/workspaces/selection/known-worktree-selection'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { joinPath } from '@/lib/path'
import { importExternalPathsToRuntime } from '@/runtime/files/imports/runtime-file-import-client'
import { showUploadProgressToast } from '@/lib/files/upload/upload-progress-toast'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { describeSharedDropFailureReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { captureWorktreeSshMutationExpectation } from '@/runtime/hosts/ssh/ssh-mutation-expectation'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { DROP_STAGING_RELATIVE_DIR } from '#shared/file-import/drop-staging-ignore'
import { openDocumentInFloatingWorkspace } from '@/components/floating-terminal/workspace/open-document-in-floating-workspace'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { isResolvedWorkspaceFileDragExecutionHost } from '@/lib/files/drop/workspace-file-drag'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import type { EditorFileDropDestination } from './editor-file-drop-destination'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { showDroppedFileOpenFailed } from './editor-file-drop-failure-toast'
import { openWslHostDropInPlace, shouldUploadRemoteEditorFileDrop } from './editor-file-drop-upload'

function getEditorFileDropOperationContext(
  store: WorktreeRuntimeOwnerState,
  worktreeId: string,
  worktreePath: string | null | undefined,
  connectionId: string | undefined
): RuntimeFileOperationArgs {
  return {
    // OS drops follow the selected workspace owner rather than the focused server.
    target: requireRuntimeTargetForFileOwner(store, worktreeId, undefined),
    worktreeId,
    worktreePath,
    connectionId
  }
}

type EditorFileDropContext = {
  fileContext: RuntimeFileOperationArgs
  worktreePath: string | undefined
  assertCurrent?: () => void
}

function captureEditorFileDropContext(
  worktreeId: string,
  workspaceResource = false
): EditorFileDropContext | null {
  const store = useAppStore.getState()
  const worktreePath = selectFileListWorktree(store, worktreeId)?.path
  try {
    if (workspaceResource) {
      const guard = captureFileExplorerOperationGuard(
        worktreeId,
        getFileExplorerOperationOwner(worktreeId)
      )
      return {
        fileContext: { ...guard.route, worktreeId, worktreePath },
        worktreePath,
        assertCurrent: guard.assertCurrent
      }
    }
    const connectionId = getConnectionId(worktreeId) ?? undefined
    return {
      fileContext: {
        ...getEditorFileDropOperationContext(store, worktreeId, worktreePath, connectionId),
        ...captureWorktreeSshMutationExpectation(store, worktreeId)
      },
      worktreePath
    }
  } catch {
    return null
  }
}

function sameEditorFileDropOwner(a: EditorFileDropContext, b: EditorFileDropContext): boolean {
  const left = a.fileContext
  const right = b.fileContext
  return (
    a.worktreePath === b.worktreePath &&
    left.connectionId === right.connectionId &&
    runtimeTargetEnvironmentId(left.target) === runtimeTargetEnvironmentId(right.target) &&
    left.expectedExecutionHostId === right.expectedExecutionHostId &&
    left.expectedSshTargetId === right.expectedSshTargetId &&
    left.expectedSshConnectionGeneration === right.expectedSshConnectionGeneration
  )
}

function showOwnerChangedError(): void {
  toast.error(
    translate(
      'auto.hooks.useGlobalFileDrop.ownerChanged',
      "Couldn't verify which host owns this workspace. Try again after it reconnects."
    ),
    // One drop can find this out twice.
    { id: 'editor-file-drop-owner-changed' }
  )
}

export function editorGroupStillExists(destination: EditorFileDropDestination): boolean {
  const { worktreeId, groupId } = destination
  return (
    !groupId ||
    !!useAppStore.getState().groupsByWorktree[worktreeId]?.some((group) => group.id === groupId)
  )
}

function canOpenEditorFileDrop(
  captured: EditorFileDropContext,
  destination: EditorFileDropDestination
): boolean {
  if (!editorGroupStillExists(destination)) {
    return false
  }
  try {
    if (captured.assertCurrent) {
      const state = useAppStore.getState()
      const { worktreeId, groupId } = destination
      const groups = state.groupsByWorktree[worktreeId] ?? []
      if (
        selectFileListWorktree(state, worktreeId)?.path !== captured.worktreePath ||
        (groupId && groups.find((group) => group.id === groupId)?.worktreeId !== worktreeId)
      ) {
        throw new Error('Destination changed')
      }
      captured.assertCurrent()
    } else {
      const current = captureEditorFileDropContext(destination.worktreeId)
      if (!current || !sameEditorFileDropOwner(captured, current)) {
        throw new Error('Owner changed')
      }
    }
    return true
  } catch {
    showOwnerChangedError()
    return false
  }
}

/** Capture destination ownership at drop time; refuse host changes during preparation instead of rerouting. */
export function captureEditorFileDropOpen(
  destination: EditorFileDropDestination,
  source?: WorkspaceFileDragSource
): (paths: readonly string[]) => Promise<void> {
  const captured = captureEditorFileDropContext(destination.worktreeId, source !== undefined)
  const sourceHost = parseExecutionHostId(source?.executionHostId)
  if (!captured || (source && !isResolvedWorkspaceFileDragExecutionHost(source.executionHostId))) {
    showOwnerChangedError()
    return async () => undefined
  }
  if (
    source &&
    ((sourceHost?.kind === 'runtime' ? 'local' : source.executionHostId) !==
      captured.fileContext.expectedExecutionHostId ||
      (source.runtimeEnvironmentId ??
        (sourceHost?.kind === 'runtime' ? sourceHost.environmentId : null)) !==
        runtimeTargetEnvironmentId(captured.fileContext.target))
  ) {
    toast.error(
      translate(
        'auto.hooks.useGlobalFileDrop.hostMismatch',
        'This editor is on a different host. Open the file from its source workspace.'
      )
    )
    return async () => undefined
  }
  return (paths) =>
    paths.length > 0 && canOpenEditorFileDrop(captured, destination)
      ? openEditorFileDropPaths(captured, destination, paths, source === undefined)
      : Promise.resolve()
}

/** What opening a tab needs, read once per drop. */
type DropTabOpener = ReturnType<typeof captureDropTabOpener>

function captureDropTabOpener(
  { fileContext }: EditorFileDropContext,
  { worktreeId, groupId }: EditorFileDropDestination
) {
  const { openFile, setActiveTabType } = useAppStore.getState()
  return {
    openFile,
    setActiveTabType,
    worktreeId,
    groupOptions: groupId ? { targetGroupId: groupId } : null,
    runtimeEnvironmentId: runtimeTargetEnvironmentId(fileContext.target)
  }
}

function openEditorFileDropPaths(
  context: EditorFileDropContext,
  destination: EditorFileDropDestination,
  paths: readonly string[],
  clientLocalPaths: boolean,
  onFolder?: (path: string) => void
): Promise<void> {
  const { target, connectionId } = context.fileContext
  const opener = captureDropTabOpener(context, destination)
  return clientLocalPaths && shouldUploadRemoteEditorFileDrop(target, connectionId)
    ? uploadAndOpenDroppedFiles(context, destination, opener, paths)
    : openDroppedFilesInPlace(context, destination, opener, paths, clientLocalPaths, onFolder)
}

/** OS drops supply client paths; upload before opening them in remote/SSH workspaces. */
async function uploadAndOpenDroppedFiles(
  context: EditorFileDropContext,
  destination: EditorFileDropDestination,
  opener: DropTabOpener,
  paths: readonly string[]
): Promise<void> {
  const { fileContext, worktreePath } = context
  const upload = await openWslHostDropInPlace(fileContext, paths, (hostPaths, onHostFolder) =>
    openEditorFileDropPaths(context, destination, hostPaths, false, onHostFolder)
  )
  if (
    upload.length === 0 ||
    (upload.length < paths.length && !canOpenEditorFileDrop(context, destination))
  ) {
    return
  }
  if (!worktreePath) {
    toast.error(
      translate(
        'auto.hooks.useGlobalFileDrop.245faa95b9',
        'No remote workspace path is available for dropped files.'
      )
    )
    return
  }
  try {
    const transfer = opener.runtimeEnvironmentId
      ? showUploadProgressToast(upload.length)
      : undefined
    const { results } = await importExternalPathsToRuntime(
      fileContext,
      upload,
      joinPath(worktreePath, DROP_STAGING_RELATIVE_DIR),
      { ensureDestinationDir: true, nameExtensionlessImages: true, transfer }
    ).finally(() => transfer?.close())
    // Rechecked per result, so it also covers the wait for the upload itself. Cancel all opens nothing.
    for (const result of transfer?.signal.aborted ? [] : results) {
      if (!canOpenEditorFileDrop(context, destination)) {
        return
      }
      if (result.status === 'imported' && result.kind !== 'directory') {
        openUploadedFile(opener, worktreePath, result.destPath)
      }
    }
    const rejected = results.filter((result) => result.status !== 'imported')
    if (rejected.length > 0) {
      toast.error(
        translate(
          'auto.hooks.useGlobalFileDrop.d720e2f855',
          'Some dropped files could not be uploaded.'
        ),
        { description: describeSharedDropFailureReason(rejected) }
      )
    }
  } catch {
    toast.error(
      translate('auto.hooks.useGlobalFileDrop.38c9f034ff', 'Failed to upload dropped files.')
    )
  }
}

function openUploadedFile(
  { openFile, setActiveTabType, worktreeId, groupOptions, runtimeEnvironmentId }: DropTabOpener,
  worktreePath: string,
  filePath: string
): void {
  const relativePath = toWorktreeRelativePath(filePath, worktreePath) ?? filePath
  setActiveTabType('editor', worktreeId)
  openFile(
    {
      filePath,
      relativePath,
      worktreeId,
      runtimeEnvironmentId: runtimeEnvironmentId ?? undefined,
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    { suppressActiveRuntimeFallback: runtimeEnvironmentId === null, ...groupOptions }
  )
}

async function openDroppedFilesInPlace(
  context: EditorFileDropContext,
  destination: EditorFileDropDestination,
  opener: DropTabOpener,
  paths: readonly string[],
  clientLocalPaths: boolean,
  onFolder?: (path: string) => void
): Promise<void> {
  // Sequential, so a multi-file drop opens its tabs in drop order.
  for (const filePath of paths) {
    if (!clientLocalPaths && !canOpenEditorFileDrop(context, destination)) {
      return
    }
    try {
      const stat = await statUserOpenedPath(context.fileContext, filePath)
      if (!canOpenEditorFileDrop(context, destination)) {
        return
      }
      if (stat.isDirectory) {
        onFolder?.(filePath)
        continue
      }
      // Escaping project links retain absolute paths so they are treated as user-named files rather than rejected project resources.
      const relativePath = stat.escapesWorktree
        ? filePath
        : droppedFileRelativePath(context, destination, filePath)
      openFileInPlace(opener, { filePath, relativePath }, clientLocalPaths)
    } catch {
      if (!clientLocalPaths) {
        // Only a drop from the OS file manager hands folders back.
        showDroppedFileOpenFailed(filePath, onFolder ? 'os' : 'workspace')
      }
    }
  }
}

function droppedFileRelativePath(
  { worktreePath }: EditorFileDropContext,
  { worktreeId }: EditorFileDropDestination,
  filePath: string
): string {
  if (!worktreePath) {
    return filePath
  }
  const fold = { foldUnicode: worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath) }
  return toWorktreeRelativePath(filePath, worktreePath, fold) || filePath
}

function openFileInPlace(
  { openFile, setActiveTabType, worktreeId, groupOptions, runtimeEnvironmentId }: DropTabOpener,
  paths: { filePath: string; relativePath: string },
  clientLocalPaths: boolean
): void {
  setActiveTabType('editor', worktreeId)
  const floating = worktreeId === FLOATING_TERMINAL_WORKTREE_ID
  if (clientLocalPaths && floating) {
    openDocumentInFloatingWorkspace(openFile, paths, groupOptions ?? {})
    return
  }
  const file = {
    ...paths,
    worktreeId,
    language: detectLanguage(paths.filePath),
    mode: 'edit' as const,
    runtimeEnvironmentId: floating ? null : (runtimeEnvironmentId ?? undefined)
  }
  if (clientLocalPaths && !groupOptions) {
    openFile(file)
    return
  }
  openFile(file, {
    ...groupOptions,
    ...(!clientLocalPaths
      ? { suppressActiveRuntimeFallback: runtimeEnvironmentId === null, focusEditor: true }
      : {}),
    ...(floating ? { preview: false, suppressActiveRuntimeFallback: true } : {})
  })
}
