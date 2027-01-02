import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { isFloatingWorkspaceWorktreeId } from '../../session/floating-workspace'
import { mobileTaskFilePath } from './mobile-task-file-path'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useCallback, useEffect, useRef } from 'react'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import { translate } from '../../i18n/mobile-i18n'
import { resolveMobileFileTabDoc } from './mobile-file-tab-doc'
import { shouldIgnoreTrimWhitespace } from '#shared/source-control/diff/diff-whitespace'
import { useMobileSourceControlSettings } from '../../source-control/settings/mobile-source-control-settings'
import { filePreviewTextRead } from '../preview/mobile-file-preview-operations'
import { markdownTabRead } from './mobile-markdown-tab-operations'
import {
  buildMarkdownDiskFallbackDoc,
  shouldReadMarkdownFromDiskAfterReadTabFailure
} from './mobile-markdown-disk-fallback'
import {
  claimDocumentRead,
  claimPendingMediaRefresh,
  clearPendingMediaRefresh,
  commitDocumentRead,
  documentReadIsCurrent,
  installDocumentReadPlaceholder,
  isRefreshableMediaDoc,
  keepFileVisibleDuringRead,
  keepMarkdownVisibleDuringRead,
  settleFileRead,
  settleMarkdownRead,
  type PendingMediaRefresh
} from './mobile-session-document-read-settlement'
import type { FileDocState, MarkdownDocState } from './session-document-state'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { askableRead } from '../../query/askable-reads'

export function useMobileSessionDocumentReaders(
  scope: Pick<MobileSessionGroups, 'route' | 'connection' | 'tabState' | 'documents'>
) {
  const { hostId, worktreeId } = scope.route
  const { client, connState } = scope.connection
  const { markdownDocsRef, setMarkdownDocs, setFileDocs } = scope.documents
  const { sessionTabsRef } = scope.tabState
  const { diffShowWhitespace } = useMobileSourceControlSettings(hostId, client, connState).settings
  const taskFolders = useOptionalRouteCapability('mobile.task-folders.v1')
  // Restored desktop tabs may still carry checkout-relative names. Git diffs keep that spelling.
  const tabPath = useCallback(
    async (tab: Extract<MobileSessionTab, { type: 'file' | 'markdown' }>) => {
      if (
        !client ||
        !taskFolders ||
        isFloatingWorkspaceWorktreeId(worktreeId) ||
        (tab.type === 'file' && tab.diffSource)
      ) {
        return tab.relativePath
      }
      return mobileTaskFilePath(client, worktreeId, tab.relativePath, tab.filePath)
    },
    [client, taskFolders, worktreeId]
  )
  const markdownReadSeqRef = useRef(new Map<string, number>())
  // Diffs built or loading under the old whitespace choice are dropped so the open tab reads them again.
  const builtWhitespaceRef = useRef(diffShowWhitespace)
  useEffect(() => {
    if (builtWhitespaceRef.current === diffShowWhitespace) {
      return
    }
    builtWhitespaceRef.current = diffShowWhitespace
    setFileDocs((prev) => {
      const next = new Map(prev)
      for (const [tabId, doc] of prev) {
        if (doc.status === 'loading' || (doc.status === 'ready' && doc.kind === 'diff')) {
          next.delete(tabId)
        }
      }
      return next
    })
  }, [diffShowWhitespace, setFileDocs])
  const fileReadSeqRef = useRef(new Map<string, number>())
  const pendingMediaRefreshRef = useRef(new Map<string, PendingMediaRefresh>())
  useEffect(() => {
    const fileReadSeqs = fileReadSeqRef.current
    // Unmounting retires every read still in flight.
    return () => fileReadSeqs.clear()
  }, [])
  useEffect(() => {
    const pendingMediaRefreshes = pendingMediaRefreshRef.current
    return () => pendingMediaRefreshes.clear()
  }, [client, hostId, worktreeId])
  const readMarkdownTab = useCallback(
    async (tab: Extract<MobileSessionTab, { type: 'markdown' }>) => {
      if (!client) {
        return
      }
      const seq = claimDocumentRead(markdownReadSeqRef.current, tab.id)
      const visibleAtStart = markdownDocsRef.current.get(tab.id)
      // Retain visible documents during refresh so WebView unmount cannot drop the caret.
      const loading: MarkdownDocState = { status: 'loading' }
      setMarkdownDocs((prev) =>
        installDocumentReadPlaceholder(prev, tab.id, loading, keepMarkdownVisibleDuringRead)
      )
      const publish = (nextDoc: MarkdownDocState) => {
        setMarkdownDocs((prev) => {
          if (!documentReadIsCurrent(markdownReadSeqRef.current, tab.id, seq)) {
            return prev
          }
          return commitDocumentRead(
            prev,
            tab.id,
            loading,
            nextDoc,
            (current, placeholder, result) =>
              settleMarkdownRead(current, placeholder, result, visibleAtStart)
          )
        })
      }
      try {
        const response = await askableRead(() =>
          markdownTabRead.request(client, { worktree: `id:${worktreeId}`, tabId: tab.id })
        )
        if (response.ok) {
          const result = markdownTabRead.interpret(response)
          publish({
            status: 'ready',
            content: result.content,
            localContent: result.content,
            baseVersion: result.version,
            isDirty: false,
            editable: result.editable === true,
            stale: result.isDirty,
            readOnlyReason: result.readOnlyReason,
            ...(result.truncated === true ? { truncated: true, byteLength: result.byteLength } : {})
          })
          return
        }
        if (!shouldReadMarkdownFromDiskAfterReadTabFailure(response as RpcFailure)) {
          throw new Error((response as RpcFailure).error.message)
        }
        // Why: a headless host fails markdown.readTab (renderer_unavailable); fall back to the on-disk file for read-only render.
        const fallback = filePreviewTextRead.interpret(
          await filePreviewTextRead.request(client, {
            worktree: `id:${worktreeId}`,
            relativePath: await tabPath(tab)
          })
        )
        if (!fallback.accepted) {
          throw new Error('Unable to read markdown')
        }
        const fileResult = fallback.value
        publish(
          buildMarkdownDiskFallbackDoc({
            content: fileResult.content,
            truncated: fileResult.truncated,
            byteLength: fileResult.byteLength,
            tabIsDirty: tab.isDirty
          })
        )
      } catch (err) {
        publish({
          status: 'error',
          message: documentReadErrorMessage(
            err,
            translate('session.documentReaders.markdownFailed', "Couldn't load markdown")
          )
        })
      }
    },
    [client, worktreeId, tabPath]
  )

  /** Answers with what it read; null once a newer read of the tab has taken over. */
  const readFileTab = useCallback(
    async (
      tab: Extract<MobileSessionTab, { type: 'file' }>,
      /** Set for a tap or Refresh; a restored or landed-on tab stays passive. */
      wakeWslDistro = false,
      options?: { refreshMedia?: boolean }
    ): Promise<FileDocState | null> => {
      if (!client) {
        return null
      }
      const seq = claimDocumentRead(fileReadSeqRef.current, tab.id)
      const refreshSeq = claimPendingMediaRefresh(
        pendingMediaRefreshRef.current,
        tab.id,
        fileTabDocumentKey(worktreeId, tab),
        seq,
        options?.refreshMedia
      )
      const isNewest = () => documentReadIsCurrent(fileReadSeqRef.current, tab.id, seq)
      const loading: FileDocState = { status: 'loading' }
      setFileDocs((prev) =>
        installDocumentReadPlaceholder(prev, tab.id, loading, keepFileVisibleDuringRead)
      )
      const publish = (nextDoc: FileDocState, diffTooLarge = false) => {
        const effectiveRefreshSeq =
          refreshSeq !== undefined && client.getState() === 'connected' ? refreshSeq : undefined
        const settledNonRefreshable = nextDoc.status === 'ready' && !isRefreshableMediaDoc(nextDoc)
        // Only the manual read clears on its own failure/offline settle; an inheriting auto read leaves it for retry.
        const ownReadUnrefreshed =
          seq === refreshSeq && (effectiveRefreshSeq === undefined || nextDoc.status !== 'ready')
        if (isNewest() && (settledNonRefreshable || ownReadUnrefreshed)) {
          clearPendingMediaRefresh(pendingMediaRefreshRef.current, tab.id, refreshSeq)
        }
        setFileDocs((prev) => {
          if (!isNewest()) {
            return prev
          }
          // A confirmed size limit supersedes stale lines. Transient failures keep the preview.
          return commitDocumentRead(
            prev,
            tab.id,
            loading,
            nextDoc,
            (current, placeholder, result) =>
              diffTooLarge
                ? result
                : settleFileRead(current, placeholder, result, effectiveRefreshSeq)
          )
        })
      }
      let resolvedPath: string | undefined
      try {
        resolvedPath = await tabPath(tab)
        const relativePath = resolvedPath
        const doc = await askableRead(() =>
          resolveMobileFileTabDoc(client, {
            worktreeId,
            relativePath,
            diffSource: tab.diffSource,
            stagedInSubmodule: tab.stagedInSubmodule,
            ...(tab.oldPath ? { oldPath: tab.oldPath } : {}),
            ignoreTrimWhitespace: shouldIgnoreTrimWhitespace(diffShowWhitespace),
            wakeWslDistro,
            isCurrent: () => isNewest() && sessionTabsRef.current.some((open) => open.id === tab.id)
          })
        )
        publish(doc)
        return isNewest() ? doc : null
      } catch (err) {
        const gitDiff = tab.diffSource === 'staged' || tab.diffSource === 'unstaged'
        const previewMessage = documentReadErrorMessage(
          err,
          gitDiff
            ? translate('session.documentReaders.diffFailed', "Couldn't load diff preview")
            : translate('session.documentReaders.fileFailed', "Couldn't load file preview")
        )
        const refusal = err instanceof Error ? err.message : ''
        // Why: diff tabs show git revisions, so only a plain file tab can share its bytes on disk.
        const shareable =
          !tab.diffSource && (refusal === 'binary_file' || refusal === 'file_too_large')
        const failed: FileDocState = {
          status: 'error',
          message: previewMessage,
          ...(shareable && resolvedPath ? { sharePath: resolvedPath } : {})
        }
        publish(failed, gitDiff && refusal === 'file_too_large')
        return isNewest() ? failed : null
      }
    },
    [client, diffShowWhitespace, sessionTabsRef, worktreeId, tabPath]
  )
  return {
    readMarkdownTab,
    readFileTab
  }
}

function fileTabDocumentKey(
  worktreeId: string,
  tab: Extract<MobileSessionTab, { type: 'file' }>
): string {
  return JSON.stringify([
    worktreeId,
    tab.relativePath,
    tab.diffSource ?? null,
    tab.oldPath ?? null,
    tab.stagedInSubmodule === true
  ])
}

// Why: older desktops refuse oversize markdown as a bare runtime_error whose message is the code.
function documentReadErrorMessage(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : ''
  if (message === 'binary_file') {
    return translate('files.filePreviewResponse.binaryUnavailable', 'Binary preview unavailable')
  }
  if (message === 'file_too_large') {
    return translate('files.filePreviewResponse.fileTooLarge', 'File too large for mobile preview')
  }
  // Why: the host only serves workspace-relative paths; a desktop tab of an external file has none.
  if (message === 'invalid_relative_path') {
    return translate(
      'session.documentReaders.outsideWorkspace',
      'This file is outside the workspace. Open it on your computer to view it.'
    )
  }
  return fallback
}
