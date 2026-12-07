import { toast } from 'sonner'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { toWorktreeRelativePath } from '../../../../../shared/terminal/links/terminal-links'
import { useAppStore } from '@/store/index'
import { basename, joinPath } from '@/lib/path'
import { importExternalPathsToRuntime } from '@/runtime/files/imports/runtime-file-import-client'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { describeSharedDropFailureReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { DROP_STAGING_RELATIVE_DIR } from '../../../../../shared/file-import/drop-staging-ignore'
import { openDocumentInFloatingWorkspace } from '@/components/floating-terminal/workspace/open-document-in-floating-workspace'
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
import {
  getPreclassifiedMarkdownPreviewFile,
  getRelativePathForEditorFileDrop,
  shouldUploadRemoteEditorFileDrop,
  type EditorFileDropOpenOptions
} from './editor-file-drop-routing'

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
          sourceContext
        })
      : Promise.resolve()
}

async function openEditorFileDropPaths(
  context: EditorFileDropContext,
  destination: EditorFileDropDestination & { readonly markdownPreview?: MarkdownPreviewDrop },
  {
    paths,
    clientLocalPaths,
    isCurrent,
    preclassifiedMarkdownFiles,
    sourceContext
  }: {
    readonly paths: readonly string[]
    readonly clientLocalPaths: boolean
    readonly isCurrent: () => boolean
    readonly preclassifiedMarkdownFiles?: EditorFileDropOpenOptions['preclassifiedMarkdownFiles']
    readonly sourceContext?: EditorFileDropContext
  }
): Promise<void> {
  const { fileContext, worktreePath } = context
  const { connectionId } = fileContext
  const { openFile, openMarkdownPreview, setActiveTabType } = useAppStore.getState()
  const { worktreeId, groupId, markdownPreview } = destination
  const groupOptions = groupId ? { targetGroupId: groupId } : null
  const runtimeEnvironmentId = runtimeTargetEnvironmentId(fileContext.target)
  const openPreview = (filePath: string, relativePath: string): void => {
    setActiveTabType('editor', worktreeId)
    openMarkdownPreview(
      {
        filePath,
        relativePath,
        worktreeId: fileContext.worktreeId ?? worktreeId,
        runtimeEnvironmentId,
        language: 'markdown'
      },
      {
        ...groupOptions,
        ...(markdownPreview ? { placementWorkspaceId: worktreeId } : {})
      }
    )
  }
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
        if (!isCurrent()) {
          return
        }
        if (result.status !== 'imported' || result.kind === 'directory') {
          continue
        }
        const maybeRelative = toWorktreeRelativePath(result.destPath, worktreePath)
        if (markdownPreview) {
          openPreview(result.destPath, maybeRelative ?? result.destPath)
          continue
        }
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

  const previews: { filePath: string; relativePath: string }[] = []
  // Sequential, so a multi-file drop opens its tabs in drop order.
  for (const filePath of paths) {
    if ((!clientLocalPaths || markdownPreview) && !isCurrent()) {
      return
    }
    const preclassified =
      !clientLocalPaths && markdownPreview && sourceContext
        ? getPreclassifiedMarkdownPreviewFile(
            filePath,
            preclassifiedMarkdownFiles,
            sourceContext.worktreePath
          )
        : null
    if (preclassified) {
      previews.push(preclassified)
      continue
    }
    try {
      const stat = await statUserOpenedPath(fileContext, filePath)
      if (!isCurrent()) {
        return
      }
      if (stat.isDirectory) {
        continue
      }
      // Escaping project links retain absolute paths so they are treated as user-named files rather than rejected project resources.
      const relativePath = getRelativePathForEditorFileDrop(
        filePath,
        worktreePath,
        stat.escapesWorktree
      )
      if (markdownPreview) {
        previews.push({ filePath, relativePath })
        continue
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
      if (!clientLocalPaths || markdownPreview) {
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
  if (previews.length && isCurrent()) {
    for (const { filePath, relativePath } of previews) {
      openPreview(filePath, relativePath)
    }
  }
}
