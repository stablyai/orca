import { loadMarkdownDropFileContent } from './editor-panel-scoped-file-load'
import { markdownDropTabScope } from '@/store/slices/editor/tabs/markdown-drop-tab-scope'
import { useCallback } from 'react'
import { translate } from '@/i18n/i18n'
import { readEditorPanelFileContent } from './editor-panel-file-reads'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  getConnectionIdForFile,
  isWorktreeConnectionResolved
} from '@/lib/workspace/ownership/connection-context'
import { useAppStore } from '@/store/index'
import { getRuntimeFileReadScope } from '@/runtime/files/runtime-file-routing'
import { keepShownCsvPreview, readEditorCsvFileContent } from '../csv/preview/csv-file-content'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import {
  WORKTREE_OWNER_NOT_READY_ERROR,
  type EditorPanelFileContentLoader,
  type UseEditorPanelFileContentLoaderParams
} from './editor-panel-content-types'
import { createRestoredEditorFileReowner } from './editor-panel-restored-file-reown'
import { findRestoredEditorWorkspaceRuntimeOwner } from '../file-ownership/restored-editor-workspace-runtime-owner'
import { editorTabFileAccess, isClientLocalReadOnlyTab } from '@/lib/files/access/local-file-access'
import { resolveAbsoluteEditorReadPlacement } from './editor-panel-absolute-read-placement'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import { stampCleanTabDiskBaseline } from '../external-changes/editor-clean-tab-disk-baseline'
import {
  applyEditorFileLoadFailure,
  getEditorFileLoadFailureContent
} from '../external-changes/editor-deleted-file-reload'
import {
  acquireEditorFileOperation,
  isSameEditorFileOperationIdentity
} from '@/lib/editor/file-operations/editor-file-operation-owner'
import { whenFloatingWorkspacePathResolved } from './when-floating-workspace-path-resolved'

export function useEditorPanelFileContentLoader({
  markdownDropView,
  fileLoadRetryAttemptsRef,
  fileReadGenerationCounterRef,
  fileReadGenerationRef,
  openFilesRef,
  outstandingFileReadsRef,
  setFileContents
}: UseEditorPanelFileContentLoaderParams): EditorPanelFileContentLoader {
  return useCallback<EditorPanelFileContentLoader>(
    async (filePath, id, worktreeId, relativePath, options) => {
      const generation = ++fileReadGenerationCounterRef.current
      fileReadGenerationRef.current[id] = generation
      outstandingFileReadsRef.current[id] = generation
      let readConnectionId: string | undefined
      let acquisition: ReturnType<typeof acquireEditorFileOperation> | null = null
      let requestedFile: OpenFile | undefined
      let requiredLive = false
      const matchesRequest = (file: OpenFile): boolean =>
        file.filePath === filePath &&
        (worktreeId === undefined || file.worktreeId === worktreeId) &&
        (relativePath === undefined || file.relativePath === relativePath)
      const scopedView = markdownDropView?.fileId === id ? markdownDropView : undefined
      const requestCurrent = (): boolean => {
        if (
          scopedView &&
          markdownDropTabScope(scopedView.workspaceId, scopedView.tabId)?.generation !==
            scopedView.scope.generation
        ) {
          return false
        }
        if (fileReadGenerationRef.current[id] !== generation) {
          return false
        }
        const live = useAppStore.getState().openFiles.find((file) => file.id === id)
        if ((live && !matchesRequest(live)) || (requiredLive && !live)) {
          return false
        }
        if (requestedFile && live && !isSameEditorFileOperationIdentity(requestedFile, live)) {
          return false
        }
        try {
          acquisition?.assertCurrent()
          return true
        } catch {
          return false
        }
      }
      try {
        if (scopedView) {
          requestedFile = useAppStore.getState().openFiles.find((file) => file.id === id)
          requiredLive = true
          if (
            !requestedFile ||
            !matchesRequest(requestedFile) ||
            requestedFile.worktreeId !== scopedView.scope.workspaceId ||
            (requestedFile.runtimeEnvironmentId ?? null) !== scopedView.scope.runtimeEnvironmentId
          ) {
            return
          }
          // Scoped disk content is withheld until this read has been revalidated.
          setFileContents((prev) => {
            if (!prev[id]) return prev
            const next = { ...prev }
            delete next[id]
            return next
          })
          const result = await loadMarkdownDropFileContent(
            scopedView.scope,
            filePath,
            !options?.force
          )
          if (requestCurrent()) {
            setFileContents((prev) => (requestCurrent() ? { ...prev, [id]: result } : prev))
          }
          return
        }
        await whenFloatingWorkspacePathResolved(worktreeId)
        const resolvedConnectionId = getConnectionIdForFile(worktreeId ?? null, filePath)
        const connectionId = resolvedConnectionId ?? undefined
        const liveAtStart = useAppStore.getState().openFiles.find((file) => file.id === id)
        const restoredOpenFile = liveAtStart ?? openFilesRef.current.find((file) => file.id === id)
        requestedFile = restoredOpenFile
        requiredLive = liveAtStart !== undefined
        if (restoredOpenFile && restoredOpenFile.filePath !== filePath) {
          return
        }
        const isLiveTailLogTab =
          restoredOpenFile?.readOnly === true && restoredOpenFile.liveTail === true
        // Client-local tabs must not inherit workspace SSH/runtime ownership; explicit stamps still route.
        const isClientLocalTab = restoredOpenFile
          ? isClientLocalReadOnlyTab(restoredOpenFile)
          : false
        let readTarget: RuntimeClientTarget =
          isClientLocalTab && restoredOpenFile?.runtimeEnvironmentId === undefined
            ? { kind: 'local' }
            : requireRuntimeTargetForFileOwner(
                useAppStore.getState(),
                worktreeId,
                restoredOpenFile?.runtimeEnvironmentId
              )
        const readOwnerEnvironmentId =
          readTarget.kind === 'environment' ? readTarget.environmentId : undefined
        readConnectionId = connectionId
        let readGrantId = restoredOpenFile?.terminalArtifactGrantId
        let readGrantPairing: number | undefined
        // Re-owning re-keys the tab, which starts a fresh load under the new owner.
        const reownRestoredFile = createRestoredEditorFileReowner({
          id,
          generation,
          generationRef: fileReadGenerationRef,
          counterRef: fileReadGenerationCounterRef,
          setFileContents
        })
        const workspaceRuntimeOwner =
          restoredOpenFile && !isClientLocalTab
            ? findRestoredEditorWorkspaceRuntimeOwner(
                useAppStore.getState(),
                restoredOpenFile,
                worktreeId
              )
            : null
        if (workspaceRuntimeOwner) {
          await reownRestoredFile(
            workspaceRuntimeOwner.route,
            workspaceRuntimeOwner.runtimeEnvironmentId
          )
          return
        }
        if (
          !isClientLocalTab &&
          resolvedConnectionId === undefined &&
          !readOwnerEnvironmentId &&
          !isWorktreeConnectionResolved(worktreeId ?? null)
        ) {
          // Unhydrated owners may be remote; fail retryably rather than turning a bad client-local read into terminal access denial.
          throw new Error(WORKTREE_OWNER_NOT_READY_ERROR)
        }
        if (restoredOpenFile?.filePath === filePath && restoredOpenFile.relativePath === filePath) {
          const placement = await resolveAbsoluteEditorReadPlacement({
            file: restoredOpenFile,
            worktreeId,
            connectionId,
            isClientLocalTab,
            runtimeEnvironmentId: readOwnerEnvironmentId,
            readTarget,
            grantId: readGrantId,
            reown: reownRestoredFile
          })
          if (!placement) {
            return
          }
          readConnectionId = placement.connectionId
          readGrantId = placement.grantId
          readGrantPairing = placement.pairing
        }
        if (restoredOpenFile && !matchesRequest(restoredOpenFile)) {
          return
        }
        acquisition =
          liveAtStart && !isClientLocalTab
            ? acquireEditorFileOperation(useAppStore.getState, liveAtStart)
            : null
        if (acquisition) {
          readTarget = acquisition.context.target
          readConnectionId = acquisition.context.connectionId
        }
        const readScope = getRuntimeFileReadScope(readTarget, readConnectionId)
        const access = restoredOpenFile
          ? editorTabFileAccess(useAppStore.getState(), restoredOpenFile)
          : undefined
        const allowPagedPreview =
          !restoredOpenFile?.isDirty &&
          (!/\.(csv|tsv)$/i.test(filePath) || useAppStore.getState().editorDrafts[id] === undefined)
        // Keep file authorization and editable drafts isolated between concurrent reads.
        const readArgs: RuntimeFileReadArgs = {
          target: readTarget,
          filePath,
          relativePath: restoredOpenFile?.relativePath ?? relativePath,
          worktreeId,
          connectionId: readConnectionId,
          expectedExternalSshTargetId: restoredOpenFile?.externalSshTargetId,
          includeLocalLogMetadata: isLiveTailLogTab,
          access,
          terminalArtifactGrantId: readGrantId,
          expectedEnvironmentPairingRevision: readGrantPairing,
          pageOversizedBinary: true,
          // Why: only an editable tab can show a notebook in the notebook view; raw views keep 50 MB.
          notebookLimit: restoredOpenFile !== undefined && !restoredOpenFile.readOnly,
          ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
        }
        const readPathKey = `${readScope ?? ''}::${filePath}`
        const key = `${readPathKey}::${JSON.stringify(acquisition?.provenance)}::${access?.kind ?? ''}${allowPagedPreview ? '' : '::editable'}${options?.wakeWslDistro ? '::wake' : ''}${readArgs.notebookLimit ? '::notebook' : ''}`
        const result = await readEditorPanelFileContent(key, options, () =>
          readEditorCsvFileContent(readArgs, allowPagedPreview)
        )
        if (!requestCurrent()) {
          return
        }
        if (result.csvPreview && useAppStore.getState().editorDrafts[id] !== undefined) {
          throw new Error(
            translate(
              'auto.components.editor.EditorPanel.csvGrewTooLarge',
              'CSV grew too large for editing. Your draft has been kept; reopen the file to preview it.'
            )
          )
        }
        if (result.csvPreview || restoredOpenFile?.csvPreviewOnly) {
          useAppStore.getState().setCsvPreviewOnly(id, Boolean(result.csvPreview))
        }
        delete fileLoadRetryAttemptsRef.current[id]
        const servedGrantId = result.terminalArtifactGrantId
        const state = useAppStore.getState()
        const tabGrantId = state.openFiles.find((file) => file.id === id)?.terminalArtifactGrantId
        // Why: the read renews a lapsed grant; keep the tab on it, as a save that renews one does. A
        // read-only copy stays off the tab, as a read-only grant does, so the next read still says so.
        if (
          servedGrantId &&
          !result.readOnly &&
          tabGrantId === readGrantId &&
          tabGrantId &&
          servedGrantId !== tabGrantId
        ) {
          state.setTerminalArtifactGrant(id, servedGrantId)
        }
        // Why: a bytes custom editor pages a binary file on the same route, a granted one through the grant that served it.
        const byteSource = result.isBinary
          ? servedGrantId
            ? { ...readArgs, terminalArtifactGrantId: servedGrantId }
            : readArgs
          : null
        const loaded = byteSource ? { ...result, byteSource } : result
        setFileContents((prev) =>
          requestCurrent() ? { ...prev, [id]: keepShownCsvPreview(prev[id], loaded) } : prev
        )
        stampCleanTabDiskBaseline(id, result)
      } catch (err) {
        if (!requestCurrent()) {
          return
        }
        const failure = getEditorFileLoadFailureContent(
          useAppStore.getState(),
          worktreeId,
          readConnectionId,
          err
        )
        applyEditorFileLoadFailure({
          error: err,
          fileId: id,
          filePath,
          tabs: openFilesRef.current,
          failure,
          setFileContents: (update) =>
            setFileContents((prev) =>
              requestCurrent() ? (typeof update === 'function' ? update(prev) : update) : prev
            )
        })
      } finally {
        if (outstandingFileReadsRef.current[id] === generation) {
          delete outstandingFileReadsRef.current[id]
        }
      }
    },
    [
      markdownDropView,
      fileLoadRetryAttemptsRef,
      fileReadGenerationCounterRef,
      fileReadGenerationRef,
      openFilesRef,
      outstandingFileReadsRef,
      setFileContents
    ]
  )
}
