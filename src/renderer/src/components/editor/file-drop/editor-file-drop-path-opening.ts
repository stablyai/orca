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
import type { EditorFileDropContext } from './editor-file-drop-ownership'
import type { EditorFileDropDestination, MarkdownPreviewDrop } from './editor-file-drop-destination'
import {
  getRelativePathForEditorFileDrop,
  preflightMarkdownPreviewDropFiles,
  shouldUploadRemoteEditorFileDrop,
  type EditorFileDropOpenOptions
} from './editor-file-drop-routing'

export async function openEditorFileDropPaths(
  context: EditorFileDropContext,
  destination: EditorFileDropDestination & { readonly markdownPreview?: MarkdownPreviewDrop },
  {
    paths,
    clientLocalPaths,
    isCurrent,
    preclassifiedMarkdownFiles,
    onIneligible,
    onAccepted,
    sourceContext
  }: {
    readonly paths: readonly string[]
    readonly clientLocalPaths: boolean
    readonly isCurrent: () => boolean
    readonly preclassifiedMarkdownFiles?: EditorFileDropOpenOptions['preclassifiedMarkdownFiles']
    readonly onIneligible?: EditorFileDropOpenOptions['onIneligible']
    readonly onAccepted?: EditorFileDropOpenOptions['onAccepted']
    readonly sourceContext?: EditorFileDropContext
  }
): Promise<void> {
  const { fileContext, worktreePath } = context
  const { connectionId } = fileContext
  const { openFile, openMarkdownPreview, setActiveTabType } = useAppStore.getState()
  const { worktreeId, groupId, markdownPreview } = destination
  const groupOptions = groupId ? { targetGroupId: groupId } : null
  const runtimeEnvironmentId = runtimeTargetEnvironmentId(fileContext.target)
  const openPreview = (filePath: string, relativePath: string): boolean => {
    setActiveTabType('editor', worktreeId)
    return openMarkdownPreview(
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
  const reportPreviewFailure = (filePath: string): void => {
    if (onAccepted) {
      return
    }
    toast.error(
      translate(
        'auto.hooks.useGlobalFileDrop.workspaceOpenFailed',
        'Could not open {{fileName}}. Open it from its source workspace and try again.',
        { fileName: basename(filePath) }
      )
    )
  }
  const openPreviewForDrop = (filePath: string, relativePath: string): void => {
    try {
      if (!openPreview(filePath, relativePath)) {
        reportPreviewFailure(filePath)
        return
      }
    } catch {
      reportPreviewFailure(filePath)
      return
    }
    onAccepted?.()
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
    const destinationDir = joinPath(worktreePath, DROP_STAGING_RELATIVE_DIR)
    let results: Awaited<ReturnType<typeof importExternalPathsToRuntime>>['results']
    try {
      // OS drops supply client paths; upload before opening them in remote/SSH workspaces.
      const imported = await importExternalPathsToRuntime(fileContext, [...paths], destinationDir, {
        ensureDestinationDir: true,
        nameExtensionlessImages: true
      })
      results = imported.results
    } catch {
      toast.error(
        translate('auto.hooks.useGlobalFileDrop.38c9f034ff', 'Failed to upload dropped files.')
      )
      return
    }
    if (markdownPreview && !isCurrent()) {
      return
    }
    if (
      markdownPreview &&
      (results.length !== paths.length ||
        results.some((result) => result.status !== 'imported' || result.kind === 'directory'))
    ) {
      if (!isCurrent()) {
        return
      }
      onIneligible?.({
        kind: 'staged-runtime-paths',
        results: [...results],
        isCurrent
      })
      return
    }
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
        openPreviewForDrop(result.destPath, maybeRelative ?? result.destPath)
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
    return
  }

  if (markdownPreview) {
    const preflight = await preflightMarkdownPreviewDropFiles({
      context,
      paths,
      isCurrent,
      preclassifiedMarkdownFiles,
      sourceContext
    })
    if (!isCurrent() || preflight.status === 'stale') {
      return
    }
    if (preflight.status === 'ineligible') {
      if (preflight.reason === 'stat-failed') {
        toast.error(
          translate(
            'auto.hooks.useGlobalFileDrop.workspaceOpenFailed',
            'Could not open {{fileName}}. Open it from its source workspace and try again.',
            { fileName: basename(preflight.filePath) }
          )
        )
      }
      onIneligible?.({ kind: 'source-paths', paths: [...paths], isCurrent })
      return
    }
    for (const { filePath, relativePath } of preflight.previews) {
      if (!isCurrent()) {
        return
      }
      openPreviewForDrop(filePath, relativePath)
    }
    return
  }

  for (const filePath of paths) {
    if (!clientLocalPaths && !isCurrent()) {
      return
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
