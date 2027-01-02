import { toast } from 'sonner'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import {
  MARKDOWN_DOCUMENT_LISTING_ERROR_MESSAGE,
  UNKNOWN_WORKSPACE_PATH_MESSAGE
} from '../../../../../../shared/file-listing/markdown-document-listing-limits'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import {
  getMarkdownDocumentIndex,
  getMarkdownDocLinkAnchor,
  resolveMarkdownDocLink
} from './markdown-doc-links'
import { selectMarkdownDocumentWorktreePath } from './markdown-document-worktree-path-selector'
import { requestSharedMarkdownDocumentList } from './markdown-document-list-request'
import { useMarkdownDocumentListTracking } from './use-markdown-document-list-tracking'
import { findRestoredEditorWorkspaceRuntimeOwner } from '../../file-ownership/restored-editor-workspace-runtime-owner'
import {
  getLatestMarkdownMembershipChangeAt,
  useMarkdownDocumentWatchRefresh
} from './use-markdown-document-watch-refresh'
import { appStoreActions } from '@/store/actions'

/** The owning project's excluded folders as one comparable string; empty for a folder workspace or none. */
function selectMarkdownExcludedPathsKey(
  state: Pick<AppState, (typeof workspaceOwnerKeys)[number]>,
  worktreeId: string
): string {
  const hostId = getKnownExecutionHostIdForWorktree(state, worktreeId)
  const repo = hostId
    ? findIndexedRepoOwnerForHost(state.repos, getRepoIdFromWorktreeId(worktreeId), hostId)
    : null
  return repo?.markdownExcludedPaths?.join('\n') ?? ''
}

type OpenMarkdownDocumentOptions = {
  anchor?: string | null
}

async function saveMarkdownAndRefreshDocuments(
  content: string,
  save: (content: string) => Promise<boolean>,
  refresh: () => Promise<void>
): Promise<boolean> {
  const didSave = await save(content)
  if (!didSave) {
    return false
  }
  await refresh()
  return true
}

type UseMarkdownDocumentsResult = {
  markdownDocuments: MarkdownDocument[]
  openMarkdownDocument: (
    document: MarkdownDocument,
    options?: OpenMarkdownDocumentOptions
  ) => Promise<void>
  onOpenDocLink: (target: string) => void
  previewProps: {
    markdownDocuments: MarkdownDocument[]
    onOpenDocument: (
      document: MarkdownDocument,
      options?: OpenMarkdownDocumentOptions
    ) => Promise<void>
  }
  mdSave: (content: string) => Promise<boolean>
}

export function useMarkdownDocuments(
  activeFile: OpenFile,
  isMarkdown: boolean,
  viewMode: MarkdownViewMode,
  onSave: (content: string) => Promise<boolean>
): UseMarkdownDocumentsResult {
  const worktreeId = activeFile.worktreeId
  // PTY metadata churn must not wake every document-link controller unless the routing path changed.
  const worktreePath = useAppStore((s) => selectMarkdownDocumentWorktreePath(s, worktreeId))
  const openFile = appStoreActions.openFile
  const openMarkdownPreview = appStoreActions.openMarkdownPreview
  const [connectionId, excludedPathsKey] = useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((state) => [
      getConnectionIdFromState(state, worktreeId),
      selectMarkdownExcludedPathsKey(state, worktreeId)
    ])
  )
  const scopeKey = JSON.stringify([
    activeFile.runtimeEnvironmentId,
    connectionId,
    worktreeId,
    worktreePath
  ])
  const [snapshot, setSnapshot] = useState<{ key: string; documents: MarkdownDocument[] } | null>(
    null
  )
  const markdownDocuments = useMemo(
    () => (snapshot?.key === scopeKey ? snapshot.documents : []),
    [scopeKey, snapshot]
  )
  const tracking = useMarkdownDocumentListTracking(markdownDocuments)
  const { requestRef, settledListingRef, relistOverdueRef, isListed } = tracking

  const refreshMarkdownDocuments = useCallback(
    async (requireFresh = false, freshAfter?: number, backgroundArg?: boolean): Promise<void> => {
      const background = backgroundArg ?? freshAfter !== undefined
      if (!worktreeId || !worktreePath) {
        return
      }
      const state = useAppStore.getState()
      const target = getRuntimeTargetForFileOwner(
        state,
        worktreeId,
        activeFile.runtimeEnvironmentId
      )
      // The content loader reowns retained tabs before metadata may use their new host.
      if (
        !target ||
        findRestoredEditorWorkspaceRuntimeOwner(
          state,
          {
            worktreeId,
            filePath: activeFile.filePath,
            externalSshTargetId: activeFile.externalSshTargetId,
            operationProvenance: activeFile.operationProvenance,
            runtimeEnvironmentId: activeFile.runtimeEnvironmentId
          },
          worktreeId
        ) ||
        (connectionId === undefined && target.kind === 'local')
      ) {
        return
      }

      const requestId = requestRef.current + 1
      requestRef.current = requestId
      relistOverdueRef.current = false
      try {
        const documents = await requestSharedMarkdownDocumentList(
          {
            target,
            worktreeId,
            worktreePath,
            connectionId: connectionId ?? undefined
          },
          worktreePath,
          { requireFresh, ...(freshAfter === undefined ? {} : { freshAfter }) }
        )
        if (requestRef.current !== requestId) {
          return
        }
        settledListingRef.current = { requestId, documents }
        setSnapshot({ key: scopeKey, documents })
      } catch (err) {
        const errorDetail = readIpcErrorDetail(err)
        const capacityExceeded = errorDetail === MARKDOWN_DOCUMENT_LISTING_ERROR_MESSAGE
        if (!capacityExceeded) {
          console.error('Failed to list markdown documents:', err)
        }
        // Watcher refreshes are background work: keep the last good list and stay quiet.
        if (requestRef.current !== requestId) {
          return
        }
        if (background) {
          // A new array drops the used mark, so retries stop once nothing on screen draws on it.
          setSnapshot((prev) => ({
            key: scopeKey,
            documents: prev?.key === scopeKey ? [...prev.documents] : []
          }))
          return
        }
        // The index is optional when opening or saving a Markdown file.
        if (!capacityExceeded && errorDetail !== UNKNOWN_WORKSPACE_PATH_MESSAGE) {
          toast.error(
            errorDetail ??
              translate(
                'auto.components.editor.useMarkdownDocuments.listFailed',
                'Failed to list Markdown documents.'
              )
          )
        }
        settledListingRef.current = null
        setSnapshot({ key: scopeKey, documents: [] })
      }
    },
    [
      activeFile.filePath,
      activeFile.externalSshTargetId,
      activeFile.operationProvenance,
      activeFile.runtimeEnvironmentId,
      connectionId,
      worktreeId,
      worktreePath,
      scopeKey,
      requestRef,
      settledListingRef,
      relistOverdueRef
    ]
  )

  const openMarkdownDocument = useCallback(
    async (
      document: MarkdownDocument,
      options: OpenMarkdownDocumentOptions = {}
    ): Promise<void> => {
      if (!worktreeId || !worktreePath) {
        return
      }
      let acquisition: ReturnType<typeof acquireEditorFileOperation>
      try {
        acquisition = acquireEditorFileOperation(useAppStore.getState, activeFile, {
          filePath: document.filePath,
          worktreePath
        })
        const stats = await statRuntimePath(acquisition.context, document.filePath)
        acquisition.assertCurrent()
        if (stats.isDirectory) {
          await refreshMarkdownDocuments(true)
          return
        }
      } catch {
        await refreshMarkdownDocuments(true)
        return
      }

      if (options.anchor || activeFile.mode === 'markdown-preview' || viewMode === 'preview') {
        // Preserve the reading surface; fragments only choose a heading within it.
        openMarkdownPreview(
          {
            filePath: document.filePath,
            relativePath: document.relativePath,
            worktreeId,
            language: 'markdown',
            runtimeEnvironmentId: acquisition.provenance.generation.route.runtimeEnvironmentId,
            operationProvenance: acquisition.provenance
          },
          { anchor: options.anchor }
        )
        return
      }

      openFile({
        filePath: document.filePath,
        relativePath: document.relativePath,
        worktreeId,
        language: 'markdown',
        runtimeEnvironmentId: acquisition.provenance.generation.route.runtimeEnvironmentId,
        operationProvenance: acquisition.provenance,
        mode: 'edit'
      })
    },
    [
      activeFile,
      openFile,
      openMarkdownPreview,
      refreshMarkdownDocuments,
      viewMode,
      worktreeId,
      worktreePath
    ]
  )

  useEffect(() => {
    if (!isMarkdown) {
      return
    }
    // Mount reads are foreground and never join a pre-change scan.
    const latestChange = worktreePath
      ? getLatestMarkdownMembershipChangeAt(activeFile.runtimeEnvironmentId, worktreePath)
      : undefined
    void refreshMarkdownDocuments(false, latestChange, false)
    return () => {
      requestRef.current += 1
      settledListingRef.current = null
    }
  }, [
    activeFile.id,
    activeFile.runtimeEnvironmentId,
    isMarkdown,
    viewMode,
    worktreePath,
    refreshMarkdownDocuments,
    requestRef,
    settledListingRef
  ])

  // A saved exclusion raises no file event, so the open editor must list again itself.
  const listedExclusionsRef = useRef({ worktreeId, excludedPathsKey })
  useEffect(() => {
    const listed = listedExclusionsRef.current
    listedExclusionsRef.current = { worktreeId, excludedPathsKey }
    if (
      isMarkdown &&
      listed.worktreeId === worktreeId &&
      listed.excludedPathsKey !== excludedPathsKey
    ) {
      void refreshMarkdownDocuments(true)
    }
  }, [excludedPathsKey, isMarkdown, refreshMarkdownDocuments, worktreeId])

  useMarkdownDocumentWatchRefresh({
    enabled: isMarkdown && !!worktreeId,
    worktreePath,
    runtimeEnvironmentId: activeFile.runtimeEnvironmentId,
    refresh: refreshMarkdownDocuments,
    tracking
  })

  const previewProps = useMemo(
    () => ({ markdownDocuments, onOpenDocument: openMarkdownDocument }),
    [markdownDocuments, openMarkdownDocument]
  )

  const mdSave = useCallback(
    (content: string) =>
      saveMarkdownAndRefreshDocuments(content, onSave, async () => {
        const relativePath = worktreePath
          ? relativePathInsideRoot(worktreePath, activeFile.filePath)
          : null
        // Saving a listed document cannot change membership; only a new one needs a listing.
        if (relativePath === null || !isListed(relativePath)) {
          await refreshMarkdownDocuments(true)
        }
      }),
    [activeFile.filePath, isListed, onSave, refreshMarkdownDocuments, worktreePath]
  )

  const onOpenDocLink = useCallback(
    (target: string) => {
      const resolution = resolveMarkdownDocLink(target, getMarkdownDocumentIndex(markdownDocuments))
      if (resolution.status === 'resolved') {
        void openMarkdownDocument(resolution.document, {
          anchor: getMarkdownDocLinkAnchor(resolution.heading)
        })
      }
    },
    [markdownDocuments, openMarkdownDocument]
  )

  return { markdownDocuments, openMarkdownDocument, onOpenDocLink, previewProps, mdSave }
}
