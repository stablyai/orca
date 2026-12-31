import { useCallback } from 'react'
import { translate } from '@/i18n/i18n'
import { readEditorPanelFileContent } from './editor-panel-file-reads'
import {
  observeExternalReadError as noteExtErr,
  observeExternalReadSuccess as noteExtOk
} from './editor-external-read-telemetry'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  getConnectionIdForFile,
  isWorktreeConnectionResolved
} from '@/lib/workspace/ownership/connection-context'
import { useAppStore } from '@/store/index'
import { isStandaloneTerminalWorkspace } from '@/lib/workspace/standalone-terminal-workspace'
import { statRuntimeReadTarget } from '@/runtime/files/reads/runtime-file-range-client'
import { filePreviewForPath } from '#shared/file-preview/file-preview-kind'
import { isSvgFilePath } from '#shared/file-preview/svg-document'
import { getRuntimeFileReadScope } from '@/runtime/files/runtime-file-routing'
import { keepShownCsvPreview, readEditorCsvFileContent } from '../csv/preview/csv-file-content'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import type { RuntimeWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  WORKTREE_OWNER_NOT_READY_ERROR,
  type EditorPanelFileContentLoader,
  type UseEditorPanelFileContentLoaderParams
} from './editor-panel-content-types'
import {
  migrateRestoredEditorFileOwner,
  restoredOwnerMigrationErrorMessage
} from '@/lib/editor/file-operations/migrate-restored-editor-file-owner'
import { findRestoredEditorWorkspaceRuntimeOwner } from '../file-ownership/restored-editor-workspace-runtime-owner'
import { editorTabFileAccess, isClientLocalReadOnlyTab } from '@/lib/files/access/local-file-access'
import { placeAbsoluteTab } from '../file-ownership/absolute-tab-placement'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import { flushClosingEditorBuffers } from '@/store/slices/editor/buffers/editor-pending-flush'
import { stampCleanTabDiskBaseline } from '../external-changes/editor-clean-tab-disk-baseline'
import {
  applyEditorFileLoadFailure,
  getEditorFileLoadFailureContent
} from '../external-changes/editor-deleted-file-reload'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import {
  editorFileReadState,
  optionsAfterChangedConnection,
  UNREACHABLE_HOST
} from './editor-file-read-state'
import { whenFloatingWorkspacePathResolved } from './when-floating-workspace-path-resolved'

export function useEditorPanelFileContentLoader({
  fileLoadRetryAttemptsRef,
  fileReadGenerationCounterRef,
  fileReadGenerationRef,
  loadFileContentRef,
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
      const readState = () =>
        editorFileReadState({
          isNewest: fileReadGenerationRef.current[id] === generation,
          live: useAppStore.getState().openFiles.find((file) => file.id === id),
          matchesRequest,
          requested: requestedFile,
          requiresLive: requiredLive,
          acquisition
        })
      const requestCurrent = (): boolean => readState() === 'current'
      const setUnlessSuperseded: typeof setFileContents = (update) =>
        setFileContents((prev) =>
          readState() === 'superseded' ? prev : typeof update === 'function' ? update(prev) : update
        )
      try {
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
        const reownRestoredFile = async (
          route: RuntimeWorkspaceFileRoute,
          runtimeEnvironmentId: string | null
        ): Promise<void> => {
          const migration = await migrateRestoredEditorFileOwner(id, route, runtimeEnvironmentId)
          if (!migration.ok) {
            throw new Error(restoredOwnerMigrationErrorMessage(migration.reason))
          }
          if (fileReadGenerationRef.current[id] !== generation) {
            return
          }
          fileReadGenerationRef.current[id] = ++fileReadGenerationCounterRef.current
          setFileContents((prev) => {
            const next = { ...prev }
            delete next[id]
            return next
          })
        }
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
          // Absolute paths in SSH workspaces belong to their resolved host, including legacy tabs without terminal-link stamps.
          const externalSshOwnerId =
            restoredOpenFile.externalSshTargetId?.trim() ||
            (isClientLocalTab ? undefined : connectionId)
          const runtimeEnvironmentId = isClientLocalTab ? undefined : readOwnerEnvironmentId
          if (isClientLocalTab) {
            readConnectionId = undefined
          } else {
            const executionHostId = externalSshOwnerId
              ? toSshExecutionHostId(externalSshOwnerId)
              : runtimeEnvironmentId
                ? toRuntimeExecutionHostId(runtimeEnvironmentId)
                : LOCAL_EXECUTION_HOST_ID
            const placement = await placeAbsoluteTab({
              state: useAppStore.getState(),
              worktreeId,
              tab: { ...restoredOpenFile, terminalArtifactGrantId: readGrantId },
              executionHostId,
              readTarget,
              runtimeEnvironmentId
            })
            if (placement.kind === 'move') {
              await reownRestoredFile(placement.route, runtimeEnvironmentId ?? null)
              return
            }
            if (placement.kind === 'grant') {
              readGrantId = placement.grantId
              readGrantPairing = placement.pairing
              // Why: a read-only grant stays off the tab, so its save asks the host again and is refused.
              if (!placement.readOnly) {
                useAppStore.getState().setTerminalArtifactGrant(id, readGrantId)
              }
            }
            if (!externalSshOwnerId) {
              // Client-local external tabs must stay off the workspace’s SSH host.
              readConnectionId = undefined
            }
          }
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
        const needsSnapshot =
          filePreviewForPath(filePath)?.kind === 'image' &&
          !isSvgFilePath(filePath) &&
          isStandaloneTerminalWorkspace(useAppStore.getState(), worktreeId)
        const result = await readEditorPanelFileContent(key, options, async () => {
          // Before the read: a later change must differ from this, not hide in it.
          const snapshot = needsSnapshot
            ? await statRuntimeReadTarget(readArgs).catch(() => undefined)
            : undefined
          const content = await readEditorCsvFileContent(readArgs, allowPagedPreview)
          return snapshot ? { ...content, snapshot } : content
        })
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
        const liveTab = state.openFiles.find((file) => file.id === id)
        const tabGrantId = liveTab?.terminalArtifactGrantId
        // Why: the read renews a lapsed grant; keep the tab on it, as a save that renews one does. A
        // read-only copy stays off the tab, as a read-only grant does, so the next read still says so.
        const renew = servedGrantId && !result.readOnly && tabGrantId && tabGrantId === readGrantId
        if (renew && servedGrantId !== tabGrantId) {
          state.setTerminalArtifactGrant(id, servedGrantId)
        }
        // Why: a bytes custom editor pages a binary file on the same route, a granted one through the grant that served it.
        const byteSource = result.isBinary
          ? servedGrantId
            ? { ...readArgs, terminalArtifactGrantId: servedGrantId }
            : readArgs
          : null
        const loaded = {
          ...result,
          ...(byteSource ? { byteSource } : {}),
          // Why: a read for no tab stamps no save baseline, so a tab opened on this text must read again.
          ...(liveTab ? {} : { isStale: true })
        }
        if (liveTab?.language === 'markdown') {
          // Why: a rich view hands typing over late; the disk text would replace it there.
          flushClosingEditorBuffers(state, [id])
        }
        setUnlessSuperseded((prev) => ({ ...prev, [id]: keepShownCsvPreview(prev[id], loaded) }))
        stampCleanTabDiskBaseline(id, result, result.diskSignature)
        noteExtOk('content', options, useAppStore.getState(), id, result, filePath)
      } catch (err) {
        if (!requestCurrent()) {
          return
        }
        const live = useAppStore.getState()
        const failure = getEditorFileLoadFailureContent(live, worktreeId, readConnectionId, err)
        noteExtErr('content', options, live, id, err, failure.loadErrorCode, filePath)
        applyEditorFileLoadFailure({
          error: err,
          fileId: id,
          filePath,
          tabs: openFilesRef.current,
          failure,
          setFileContents: setUnlessSuperseded
        })
      } finally {
        if (outstandingFileReadsRef.current[id] === generation) {
          delete outstandingFileReadsRef.current[id]
        }
        if (readState() === 'owner-changed') {
          const again = optionsAfterChangedConnection(options)
          if (again) {
            void loadFileContentRef.current?.(filePath, id, worktreeId, relativePath, again)
          } else {
            setFileContents((prev) => (prev[id] ? prev : { ...prev, [id]: UNREACHABLE_HOST }))
          }
        }
      }
    },
    [
      fileLoadRetryAttemptsRef,
      fileReadGenerationCounterRef,
      fileReadGenerationRef,
      loadFileContentRef,
      openFilesRef,
      outstandingFileReadsRef,
      setFileContents
    ]
  )
}
