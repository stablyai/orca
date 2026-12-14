import { toast } from 'sonner'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isResolvedWorkspaceFileDragExecutionHost } from '@/lib/files/drop/workspace-file-drag'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import {
  canOpenEditorFileDrop,
  captureEditorFileDropContext,
  showOwnerChangedError,
  type EditorFileDropContext
} from './editor-file-drop-ownership'
import type { EditorFileDropDestination, MarkdownPreviewDrop } from './editor-file-drop-destination'
import type { EditorFileDropOpenOptions } from './editor-file-drop-routing'
import { openEditorFileDropPaths } from './editor-file-drop-path-opening'

export {
  editorGroupStillExists,
  getEditorFileDropOperationContext
} from './editor-file-drop-ownership'

/** Capture destination ownership at drop time; refuse host changes during preparation instead of rerouting. */
export function captureEditorFileDropOpen(
  destination: EditorFileDropDestination & { readonly markdownPreview?: MarkdownPreviewDrop },
  source?: WorkspaceFileDragSource,
  sourceContext?: EditorFileDropContext
): (paths: readonly string[], options?: EditorFileDropOpenOptions) => Promise<void> {
  const { markdownPreview } = destination
  const captured = captureEditorFileDropContext(
    destination.worktreeId,
    source !== undefined ||
      (markdownPreview !== undefined && destination.worktreeId !== FLOATING_TERMINAL_WORKTREE_ID)
  )
  const sourceHost = parseExecutionHostId(source?.executionHostId)
  if (!captured || (source && !isResolvedWorkspaceFileDragExecutionHost(source.executionHostId))) {
    if (markdownPreview) {
      return async (paths) => {
        if (paths.length) {
          showOwnerChangedError()
        }
      }
    }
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
  const { fileContext } = captured
  if (
    markdownPreview &&
    (runtimeTargetEnvironmentId(fileContext.target) !== markdownPreview.runtimeEnvironmentId ||
      fileContext.expectedExecutionHostId !== markdownPreview.expectedExecutionHostId ||
      fileContext.expectedSshConnectionGeneration !==
        markdownPreview.expectedSshConnectionGeneration)
  ) {
    return (paths) => {
      if (paths.length) {
        showOwnerChangedError()
      }
      return Promise.resolve()
    }
  }
  const isSourceCurrent = (): boolean => {
    try {
      sourceContext?.assertCurrent?.()
      return true
    } catch {
      showOwnerChangedError()
      return false
    }
  }
  const isCurrent = () =>
    (markdownPreview?.isCurrent() ?? true) &&
    canOpenEditorFileDrop(captured, destination) &&
    isSourceCurrent()
  return (paths, options) =>
    paths.length > 0 && isCurrent()
      ? openEditorFileDropPaths(sourceContext ?? captured, destination, {
          paths,
          clientLocalPaths: source === undefined,
          isCurrent,
          preclassifiedMarkdownFiles: options?.preclassifiedMarkdownFiles,
          onIneligible: options?.onIneligible,
          onAccepted: options?.onAccepted,
          sourceContext
        })
      : Promise.resolve()
}
