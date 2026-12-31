import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { Keyboard } from 'react-native'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { keepReturnedFile } from '../../session/tabs/pending-session-selection'
import { useSessionLeaveGuard } from '../../session/session-leave-guard'
import { useLeaveSession } from '../../session/use-leave-session'
import { withSourceStyle } from '../../components/rich-markdown/source-style'
import { markdownTabRead, markdownTabSave } from './mobile-markdown-tab-operations'
import { dropMarkdownTabDraft } from '../../drafts/document-edit-draft-rows'
import { lostWriteText } from '../../query/offline-refusal'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import type { DirtyMarkdownDraft } from './session-document-state'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'

type MarkdownTab = Extract<MobileSessionTab, { type: 'markdown' }>
type MarkdownSaveOptions = {
  /** Replaces what the computer has now, whatever these words were typed on. */
  overwrite?: boolean
  /** The question's words, which a relaunch may have kept out of the open document. */
  draft?: DirtyMarkdownDraft
}

function markdownSaveErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return translate('session.useMarkdownActions.saveFailed', 'Save failed')
  }
  return error.message === 'not_utf8'
    ? translate(
        'files.filePreviewScreen.notUtf8',
        "This file isn't UTF-8 text, so it can't be saved here"
      )
    : (lostWriteText(error) ?? error.message)
}

export function useMobileSessionMarkdownActions(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'documents'
    | 'selection'
    | 'markdownSaves'
    | 'feedback'
    | 'dictationControls'
    | 'tabApplication'
    | 'documentReaders'
  >
) {
  const t = useMobileTranslation()
  const { client } = scope.connection
  const { sessionTabs } = scope.tabState
  const { setMarkdownDocs, markdownDocs } = scope.documents
  const { markdownSaveInFlightRef } = scope.markdownSaves
  const { hold: holdLeaveForDictation, holdsLeave: dictationHoldsLeave } =
    scope.dictationControls.dictationLeaveHold
  const clipboard = useClipboardWriter()
  const executionHost = useWorkspaceExecutionHost()
  const draftScope = useMemo(
    () => ({ hostId: scope.route.hostId, executionHost, worktreeId: scope.route.worktreeId }),
    [executionHost, scope.route.hostId, scope.route.worktreeId]
  )
  const scopeRef = useRef(scope)
  useLayoutEffect(() => {
    scopeRef.current = scope
  })
  // Tabs typed in while their save was on the wire: that save must not claim the newer text.
  const editedDuringSaveRef = useRef(new Set<string>())
  // What a save sent when the connection took its answer: the file may hold it already.
  const lostSavesRef = useRef(new Map<string, string>())
  const updateMarkdownLocalContent = useCallback(
    (tabId: string, content: string) => {
      keepReturnedFile(scopeRef.current.selection.pendingSelectionRef, tabId)
      if (markdownSaveInFlightRef.current.has(tabId)) {
        editedDuringSaveRef.current.add(tabId)
      }
      setMarkdownDocs((prev) => {
        const current = prev.get(tabId)
        if (current?.status !== 'ready') {
          return prev
        }
        const next = new Map(prev)
        next.set(tabId, {
          ...current,
          localRevision: (current.localRevision ?? 0) + 1,
          localContent: content,
          isDirty: content !== current.content,
          savedFrom: undefined,
          saveError: undefined
        })
        return next
      })
    },
    [markdownSaveInFlightRef, setMarkdownDocs]
  )

  const copyMarkdownText = useCallback(
    async (text: string, copied = translate('common.copied', 'Copied')) => {
      // Contain fire-and-forget clipboard refusal so Copied cannot remain as false success feedback.
      try {
        await clipboard.writeText(text)
      } catch {
        triggerError()
        scopeRef.current.feedback.showToast(
          translate('session.useMarkdownActions.copyFailed', "Couldn't copy"),
          1500
        )
        return
      }
      scopeRef.current.feedback.showToast(copied)
    },
    [clipboard]
  )

  const getDirtyMarkdownDrafts = useCallback(() => {
    const drafts: DirtyMarkdownDraft[] = []
    for (const [tabId, doc] of markdownDocs) {
      if (doc.status === 'ready' && doc.isDirty) {
        const tab = sessionTabs.find((candidate) => candidate.id === tabId)
        drafts.push({
          tabId,
          title: tab?.title || t('session.useMarkdownActions.markdownTitle', 'Markdown'),
          content: doc.localContent,
          saving: doc.saving
        })
      }
    }
    return drafts
  }, [markdownDocs, sessionTabs, t])

  const leaveSession = useLeaveSession(scope.route)

  // Given up in the sheet, so none is offered back next time. False when the phone still holds one.
  const dropMarkdownDrafts = useCallback(
    async (drafts: readonly DirtyMarkdownDraft[]): Promise<boolean> => {
      const { forgetIndexedMarkdownDraft, discardOrphanedMarkdownDraft } =
        scopeRef.current.tabApplication
      const dropped = await Promise.all(
        drafts.map(async ({ tabId, keptOnVersion }) => {
          if (keptOnVersion !== undefined) {
            return discardOrphanedMarkdownDraft(tabId)
          }
          dropMarkdownTabDraft(draftScope, tabId)
          forgetIndexedMarkdownDraft(tabId)
          return true
        })
      )
      return dropped.every(Boolean)
    },
    [draftScope]
  )

  /** Whether Back would leave at once, with nothing unsaved to ask about first. */
  const canLeaveSession = useCallback(
    () => !dictationHoldsLeave && getDirtyMarkdownDrafts().length === 0,
    [dictationHoldsLeave, getDirtyMarkdownDrafts]
  )

  const requestLeaveSession = useCallback(
    (pending?: DirtyMarkdownDraft[]) => {
      if (holdLeaveForDictation()) {
        return
      }
      const dirtyDrafts = pending ?? getDirtyMarkdownDrafts()
      if (dirtyDrafts.length === 0) {
        leaveSession()
        return
      }
      Keyboard.dismiss()
      scopeRef.current.documents.setUnsavedNotes({ drafts: dirtyDrafts, proceed: leaveSession })
    },
    [getDirtyMarkdownDrafts, holdLeaveForDictation, leaveSession]
  )

  useSessionLeaveGuard(dictationHoldsLeave ? holdLeaveForDictation : null)

  const discardMarkdownLocalContent = useCallback(
    (tab: MarkdownTab) => {
      const current = markdownDocs.get(tab.id)
      if (current?.status !== 'ready') {
        return
      }
      if (!current.isDirty) {
        if (!scopeRef.current.tabApplication.orphanedMarkdownTabIdsRef.current.has(tab.id)) {
          void scopeRef.current.documentReaders.readMarkdownTab(tab)
        }
        return
      }
      Keyboard.dismiss()
      scopeRef.current.documents.setDiscardMarkdownTarget(tab)
    },
    [markdownDocs]
  )

  const confirmDiscardMarkdown = useCallback(() => {
    const s = scopeRef.current
    const target = s.documents.discardMarkdownTarget
    s.documents.setDiscardMarkdownTarget(null)
    if (!target) {
      return
    }
    if (s.tabApplication.orphanedMarkdownTabIdsRef.current.has(target.id)) {
      void s.tabApplication
        .discardOrphanedMarkdownDraft(target.id)
        .then((ok) => ok || triggerError())
      return
    }
    dropMarkdownTabDraft(draftScope, target.id)
    s.tabApplication.forgetIndexedMarkdownDraft(target.id)
    void s.documentReaders.readMarkdownTab(target)
  }, [draftScope])

  const sendMarkdownSave = useCallback(
    async (tab: MarkdownTab, { overwrite, draft }: MarkdownSaveOptions): Promise<boolean> => {
      const { keptOnVersion } = draft ?? {}
      const kept = draft && keptOnVersion !== undefined
      const current = markdownDocs.get(tab.id)
      const edits = kept
        ? { baseVersion: keptOnVersion, content: draft.content }
        : current?.status === 'ready' && current.editable
          ? { baseVersion: current.baseVersion, content: current.localContent }
          : null
      if (!client || !edits) {
        return false
      }
      editedDuringSaveRef.current.delete(tab.id)
      const saveSeq =
        (scopeRef.current.markdownSaves.markdownSaveSeqRef.current.get(tab.id) ?? 0) + 1
      scopeRef.current.markdownSaves.markdownSaveSeqRef.current.set(tab.id, saveSeq)
      setMarkdownDocs((prev) => {
        const existing = prev.get(tab.id)
        if (existing?.status !== 'ready') {
          return prev
        }
        return new Map(prev).set(tab.id, {
          ...existing,
          localRevision: (existing.localRevision ?? 0) + 1,
          saving: true,
          saveError: undefined
        })
      })
      triggerSelection()
      const target = { worktree: `id:${scopeRef.current.route.worktreeId}`, tabId: tab.id }
      const lost = lostSavesRef.current.get(tab.id)
      let sent: string | undefined
      try {
        // Why re-read: the save still refuses a change made after the one being overwritten.
        const read =
          overwrite || lost !== undefined
            ? markdownTabRead.interpret(await markdownTabRead.request(client, target))
            : undefined
        const onFile = overwrite || read?.content === lost ? read : undefined
        const source =
          onFile?.content ?? (current?.status === 'ready' ? current.content : undefined)
        sent = source === undefined ? edits.content : await withSourceStyle(source, edits.content)
        const response = await markdownTabSave.request(client, {
          ...target,
          baseVersion: onFile?.version ?? edits.baseVersion,
          content: sent
        })
        const result = markdownTabSave.interpret(response)
        lostSavesRef.current.delete(tab.id)
        if (scopeRef.current.markdownSaves.markdownSaveSeqRef.current.get(tab.id) !== saveSeq) {
          return false
        }
        const editedSince = editedDuringSaveRef.current.has(tab.id)
        setMarkdownDocs((prev) => {
          const existing = prev.get(tab.id)
          const revision = existing?.status === 'ready' ? existing.localRevision : 0
          // Edits typed while this save was sending stay a dirty draft on top of what landed.
          const localContent =
            editedSince && existing?.status === 'ready' ? existing.localContent : result.content
          return new Map(prev).set(tab.id, {
            localRevision: (revision ?? 0) + 1,
            status: 'ready',
            content: result.content,
            localContent,
            savedFrom: edits.content,
            baseVersion: result.version,
            isDirty: localContent !== result.content,
            editable: true
          })
        })
        scopeRef.current.markdownSaves.markdownSaveSeqRef.current.delete(tab.id)
        if (editedSince) {
          return false
        }
        // The reader may be gone by now (another tab is showing), so the saved edits leave the store here.
        dropMarkdownTabDraft(
          draftScope,
          tab.id,
          kept ? { content: draft.content, baseHash: keptOnVersion } : undefined
        )
        scopeRef.current.tabApplication.forgetIndexedMarkdownDraft(tab.id)
        scopeRef.current.feedback.showToast(translate('session.useMarkdownActions.saved', 'Saved'))
        return true
      } catch (error) {
        triggerError()
        if (sent !== undefined && isRpcDeliveryUnknown(error)) {
          lostSavesRef.current.set(tab.id, sent)
        }
        const conflict = error instanceof Error && error.message === 'conflict'
        const message = markdownSaveErrorMessage(error)
        if (scopeRef.current.markdownSaves.markdownSaveSeqRef.current.get(tab.id) !== saveSeq) {
          return false
        }
        setMarkdownDocs((prev) => {
          const existing = prev.get(tab.id)
          if (existing?.status !== 'ready') {
            return prev
          }
          return new Map(prev).set(tab.id, {
            ...existing,
            localRevision: (existing.localRevision ?? 0) + 1,
            saving: false,
            // Kept words are not in this document; its own bar offers them.
            ...(kept
              ? {}
              : conflict
                ? { conflict: true }
                : {
                    saveError:
                      message || translate('session.useMarkdownActions.saveFailed', 'Save failed')
                  })
          })
        })
        return false
      }
    },
    [client, draftScope, markdownDocs, setMarkdownDocs]
  )

  // Resolves true only when the words landed and nothing newer replaced them, so Leave can trust it.
  const saveMarkdownTab = useCallback(
    (tab: MarkdownTab, options: MarkdownSaveOptions = {}): Promise<boolean> => {
      const saves = markdownSaveInFlightRef.current
      const running = saves.get(tab.id)
      if (running) {
        return running
      }
      const save = sendMarkdownSave(tab, options).finally(() => saves.delete(tab.id))
      saves.set(tab.id, save)
      return save
    },
    [markdownSaveInFlightRef, sendMarkdownSave]
  )

  return {
    updateMarkdownLocalContent,
    copyMarkdownText,
    getDirtyMarkdownDrafts,
    canLeaveSession,
    leaveSession,
    dropMarkdownDrafts,
    requestLeaveSession,
    discardMarkdownLocalContent,
    confirmDiscardMarkdown,
    saveMarkdownTab
  }
}
