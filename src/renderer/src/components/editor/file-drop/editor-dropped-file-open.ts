import { toast } from 'sonner'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { toWorktreeRelativePath } from '../../../../../shared/terminal/links/terminal-links'
import { useAppStore } from '@/store/index'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { basename, joinPath } from '@/lib/path'
import { importExternalPathsToRuntime } from '@/runtime/files/imports/runtime-file-import-client'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { describeSharedDropFailureReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { captureWorktreeSshMutationExpectation } from '@/runtime/hosts/ssh/ssh-mutation-expectation'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { DROP_STAGING_RELATIVE_DIR } from '../../../../../shared/file-import/drop-staging-ignore'
import { openDocumentInFloatingWorkspace } from '@/components/floating-terminal/workspace/open-document-in-floating-workspace'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isResolvedWorkspaceFileDragExecutionHost } from '@/lib/files/drop/workspace-file-drag'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '../../right-sidebar/file-explorer/navigation/file-explorer-operation-owner'
import type {
  EditorFileDropDestination,
  EditorFileDropPreview
} from './editor-file-drop-destination'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function shouldUploadRemoteEditorFileDrop(
  target: RuntimeClientTarget,
  connectionId: string | null | undefined
): boolean {
  return target.kind === 'environment' || Boolean(connectionId?.trim())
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
  const worktreePath = store.getKnownWorktreeById(worktreeId)?.path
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
    return {
      fileContext: {
        // OS drops follow the selected workspace owner rather than the focused server.
        target: requireRuntimeTargetForFileOwner(store, worktreeId, undefined),
        worktreeId,
        worktreePath,
        connectionId: getConnectionId(worktreeId) ?? undefined,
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
    )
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
        state.getKnownWorktreeById(worktreeId)?.path !== captured.worktreePath ||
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
  source?: WorkspaceFileDragSource,
  preview?: EditorFileDropPreview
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
  const open = (paths: readonly string[]): Promise<void> =>
    paths.length > 0 && canOpenEditorFileDrop(captured, destination)
      ? openEditorFileDropPaths(captured, destination, paths, source === undefined)
      : Promise.resolve()
  if (!preview) {
    return open
  }
  // Why: previews pass the same destination and host checks first; a late source fallback
  // goes back through `open`, so it is checked again when it runs.
  return (paths) =>
    paths.length > 0 && canOpenEditorFileDrop(captured, destination)
      ? open(preview(paths, (fallback) => void open(fallback)))
      : Promise.resolve()
}

async function openEditorFileDropPaths(
  context: EditorFileDropContext,
  destination: EditorFileDropDestination,
  paths: readonly string[],
  clientLocalPaths: boolean
): Promise<void> {
  const { fileContext, worktreePath } = context
  const { connectionId } = fileContext
  const { openFile, setActiveTabType } = useAppStore.getState()
  const { worktreeId, groupId } = destination
  const groupOptions = groupId ? { targetGroupId: groupId } : null
  const runtimeEnvironmentId = runtimeTargetEnvironmentId(fileContext.target)
  if (clientLocalPaths && shouldUploadRemoteEditorFileDrop(fileContext.target, connectionId)) {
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
      // OS drops supply client paths; upload before opening them in remote/SSH workspaces.
      const destinationDir = joinPath(worktreePath, DROP_STAGING_RELATIVE_DIR)
      const { results } = await importExternalPathsToRuntime(
        fileContext,
        [...paths],
        destinationDir,
        { ensureDestinationDir: true, nameExtensionlessImages: true }
      )
      // Rechecked per result, so it also covers the wait for the upload itself.
      for (const result of results) {
        if (!canOpenEditorFileDrop(context, destination)) {
          return
        }
        if (result.status !== 'imported' || result.kind === 'directory') {
          continue
        }
        const maybeRelative = toWorktreeRelativePath(result.destPath, worktreePath)
        setActiveTabType('editor', worktreeId)
        openFile(
          {
            filePath: result.destPath,
            relativePath: maybeRelative ?? result.destPath,
            worktreeId,
            runtimeEnvironmentId: runtimeEnvironmentId ?? undefined,
            language: detectLanguage(result.destPath),
            mode: 'edit'
          },
          { suppressActiveRuntimeFallback: runtimeEnvironmentId === null, ...groupOptions }
        )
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
    return
  }

  // Sequential, so a multi-file drop opens its tabs in drop order.
  for (const filePath of paths) {
    if (!clientLocalPaths && !canOpenEditorFileDrop(context, destination)) {
      return
    }
    try {
      const stat = await statUserOpenedPath(fileContext, filePath)
      if (!canOpenEditorFileDrop(context, destination)) {
        return
      }
      if (stat.isDirectory) {
        continue
      }
      let relativePath = filePath
      // Escaping project links retain absolute paths so they are treated as user-named files rather than rejected project resources.
      if (worktreePath && !stat.escapesWorktree) {
        const fold = { foldUnicode: worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath) }
        const maybeRelative = toWorktreeRelativePath(filePath, worktreePath, fold)
        if (maybeRelative) {
          relativePath = maybeRelative
        }
      }
      setActiveTabType('editor', worktreeId)
      const floating = worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      if (clientLocalPaths && floating) {
        openDocumentInFloatingWorkspace(openFile, { filePath, relativePath }, groupOptions ?? {})
        continue
      }
      const file = {
        filePath,
        relativePath,
        worktreeId,
        language: detectLanguage(filePath),
        mode: 'edit' as const,
        runtimeEnvironmentId: floating ? null : (runtimeEnvironmentId ?? undefined)
      }
      if (!clientLocalPaths || groupOptions) {
        openFile(file, {
          ...groupOptions,
          ...(!clientLocalPaths
            ? { suppressActiveRuntimeFallback: runtimeEnvironmentId === null, focusEditor: true }
            : {}),
          ...(floating ? { preview: false, suppressActiveRuntimeFallback: true } : {})
        })
      } else {
        openFile(file)
      }
    } catch {
      if (!clientLocalPaths) {
        toast.error(
          translate(
            'auto.hooks.useGlobalFileDrop.workspaceOpenFailed',
            'Could not open {{fileName}}. Open it from its source workspace and try again.',
            { fileName: basename(filePath) }
          )
        )
      }
    }
  }
}
