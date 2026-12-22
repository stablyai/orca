import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import { applyMarkdownChanges } from './markdown-document-changes'
import { useOpenMarkdownDocument } from './use-open-markdown-document'
import { toast } from 'sonner'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import { MARKDOWN_DOCUMENT_LISTING_ERROR_MESSAGE } from '../../../../../../shared/file-listing/markdown-document-listing-limits'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import '@/lib/workspace/ownership/connection-context'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import {
  getMarkdownDocumentIndex,
  getMarkdownDocLinkAnchor,
  resolveMarkdownDocLink
} from './markdown-doc-links'
import { selectMarkdownDocumentWorktreePath } from './markdown-document-worktree-path-selector'
import {
  getMarkdownDocumentRelativePaths,
  requestSharedMarkdownDocumentList
} from './markdown-document-list-request'
import { findRestoredEditorWorkspaceRuntimeOwner } from '../../file-ownership/restored-editor-workspace-runtime-owner'
import {
  getLatestMarkdownMembershipChangeAt,
  useMarkdownDocumentWatchRefresh
} from './use-markdown-document-watch-refresh'

export function useMarkdownDocuments(
  activeFile: OpenFile,
  isMarkdown: boolean,
  viewMode: MarkdownViewMode,
  onSave: (content: string) => Promise<boolean>,
  visible = true
) {
  const worktreeId = activeFile.worktreeId
  // PTY metadata churn must not wake every document-link controller unless the routing path changed.
  const worktreePath = useAppStore((s) => selectMarkdownDocumentWorktreePath(s, worktreeId))
  const connectionId = useAppStore((state) => getConnectionIdFromState(state, worktreeId))
  const scopeKey = JSON.stringify([
    activeFile.runtimeEnvironmentId,
    connectionId,
    worktreeId,
    worktreePath
  ])
  const [snapshot, setSnapshot] = useState<{ key: string; documents: MarkdownDocument[] } | null>(
    null
  )
  const requestRef = useRef(0)
  const revision = useRef(0)
  const visibleScope = useRef<string | null>(null)
  const hiddenSaveAt = useRef<number | undefined>(undefined)
  const lastAttempt = useRef<number | null>(null)
  // Only the latest listing, once settled, proves membership: an in-flight one may predate a delete.
  const settledListingRef = useRef<{ requestId: number; documents: MarkdownDocument[] } | null>(
    null
  )

  const isListed = useCallback((relativePath: string): boolean => {
    const listing = settledListingRef.current
    return (
      listing?.requestId === requestRef.current &&
      getMarkdownDocumentRelativePaths(listing.documents).has(relativePath)
    )
  }, [])

  const applyChanges = useCallback(
    (events: readonly FsChangeEvent[]) => {
      const listing = settledListingRef.current
      if (
        !worktreePath ||
        !listing ||
        listing.requestId !== requestRef.current ||
        activeFile.runtimeEnvironmentId ||
        connectionId
      ) {
        return false
      }
      const documents = applyMarkdownChanges(
        listing.documents,
        worktreePath,
        events,
        window.api?.fs?.markdownExcludedDirectories ?? []
      )
      if (!documents) {
        return false
      }
      if (documents !== listing.documents) {
        setSnapshot({ key: scopeKey, documents })
      }
      settledListingRef.current = { ...listing, documents }
      return true
    },
    [worktreePath, scopeKey, activeFile.runtimeEnvironmentId, connectionId]
  )

  const refreshMarkdownDocuments = useCallback(
    async (requireFresh = false, freshAfter?: number, backgroundArg?: boolean): Promise<void> => {
      const background = backgroundArg ?? freshAfter !== undefined
      if (!worktreeId || !worktreePath || visibleScope.current !== scopeKey) {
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
      const startedAtRevision = revision.current
      lastAttempt.current = performance.now()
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
        // Under sustained changes publish progress, but only reuse a clean index.
        if (revision.current === startedAtRevision) {
          settledListingRef.current = { requestId, documents }
        }
        setSnapshot({ key: scopeKey, documents })
      } catch (err) {
        const errorDetail = readIpcErrorDetail(err)
        const capacityExceeded = errorDetail === MARKDOWN_DOCUMENT_LISTING_ERROR_MESSAGE
        if (!capacityExceeded) {
          console.error('Failed to list markdown documents:', err)
        }
        // Watcher refreshes are background work: keep the last good list and stay quiet.
        if (background || requestRef.current !== requestId) {
          return
        }
        // The index is optional when opening or saving a Markdown file.
        if (!capacityExceeded) {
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
      scopeKey
    ]
  )

  const openMarkdownDocument = useOpenMarkdownDocument(
    activeFile,
    worktreePath,
    viewMode,
    refreshMarkdownDocuments
  )

  useEffect(() => {
    return () => {
      settledListingRef.current = null
      lastAttempt.current = null
      hiddenSaveAt.current = undefined
    }
  }, [scopeKey, isMarkdown])

  useEffect(() => {
    if (!isMarkdown || !visible || !worktreePath) {
      return
    }
    visibleScope.current = scopeKey
    const change = getLatestMarkdownMembershipChangeAt(
      activeFile.runtimeEnvironmentId,
      worktreePath
    )
    const saved = hiddenSaveAt.current
    const latestChange = saved === undefined ? change : Math.max(change ?? 0, saved)
    const cached = settledListingRef.current
    if (!cached || cached.requestId !== requestRef.current) {
      void refreshMarkdownDocuments(false, latestChange, false)
    }
    return () => {
      visibleScope.current = null
      if (settledListingRef.current?.requestId !== requestRef.current) {
        requestRef.current += 1
      }
    }
  }, [
    activeFile.runtimeEnvironmentId,
    scopeKey,
    visible,
    isMarkdown,
    worktreePath,
    refreshMarkdownDocuments
  ])

  const invalidate = useCallback(() => {
    settledListingRef.current = null
    revision.current += 1
  }, [])

  useMarkdownDocumentWatchRefresh({
    invalidate,
    enabled: isMarkdown && !!worktreeId,
    visible,
    worktreePath,
    runtimeEnvironmentId: activeFile.runtimeEnvironmentId,
    connectionId,
    refresh: refreshMarkdownDocuments,
    isListed,
    applyChanges,
    lastAttempt
  })

  const markdownDocuments = useMemo(
    () => (snapshot?.key === scopeKey ? snapshot.documents : []),
    [scopeKey, snapshot]
  )

  const previewProps = useMemo(
    () => ({ markdownDocuments, onOpenDocument: openMarkdownDocument }),
    [markdownDocuments, openMarkdownDocument]
  )

  const mdSave = useCallback(
    async (content: string) => {
      if (!(await onSave(content))) {
        return false
      }
      const relativePath = worktreePath
        ? relativePathInsideRoot(worktreePath, activeFile.filePath)
        : null
      // Saving a listed document cannot change membership; only a new one needs a listing.
      if (relativePath && isListed(relativePath)) {
        return true
      }
      if (visibleScope.current !== scopeKey) {
        if (visibleScope.current !== null) {
          return true
        }
        invalidate()
        hiddenSaveAt.current = performance.now()
        return true
      }
      if (
        !applyChanges([{ kind: 'create', absolutePath: activeFile.filePath, isDirectory: false }])
      ) {
        await refreshMarkdownDocuments(true)
      }
      return true
    },
    [
      activeFile.filePath,
      isListed,
      onSave,
      refreshMarkdownDocuments,
      worktreePath,
      scopeKey,
      invalidate,
      applyChanges
    ]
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
