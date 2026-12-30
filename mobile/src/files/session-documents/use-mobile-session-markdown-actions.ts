import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { Keyboard } from 'react-native'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useLeaveHostList } from '../../navigation/route-handoff'
import { RouteBesideHostListContext } from '../../navigation/route-shown'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { keepReturnedFile } from '../../session/tabs/pending-session-selection'
import { useSessionLeaveGuard } from '../../session/session-leave-guard'
import { markdownTabSave } from './mobile-markdown-tab-operations'
import { dropMarkdownTabDraft } from '../../drafts/document-edit-draft-rows'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import type { DirtyMarkdownDraft } from './session-document-state'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'

// Longer than a screen takes to close, so only a Back the app ignored gets this far.
const IGNORED_BACK_MS = 1000

function markdownSaveErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return translate('session.useMarkdownActions.saveFailed', 'Save failed')
  }
  return error.message === 'not_utf8'
    ? translate(
        'files.filePreviewScreen.notUtf8',
        "This file isn't UTF-8 text, so it can't be saved here"
      )
    : error.message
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
          content: doc.localContent
        })
      }
    }
    return drafts
  }, [markdownDocs, sessionTabs, t])

  const ignoredBack = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(ignoredBack.current), [])
  const besideHostList = useContext(RouteBesideHostListContext)
  const leaveHost = useLeaveHostList(true)
  // Read when a save finishes, which can be after a rotation.
  const leaveHostRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    leaveHostRef.current = besideHostList ? leaveHost : null
  })
  const leaveSession = useCallback(() => {
    // Going back would only empty this side: the list is on screen already.
    if (leaveHostRef.current) {
      leaveHostRef.current()
      return
    }
    const { router: leaving } = scopeRef.current.route
    const alone = !leaving.canGoBack()
    leaving.back()
    if (!alone) {
      return
    }
    // The page's Back hands the exit to the app, and older apps ignore it when nothing is beneath the page.
    clearTimeout(ignoredBack.current)
    ignoredBack.current = setTimeout(() => {
      const { hostId, router } = scopeRef.current.route
      if (!router.canGoBack()) {
        router.replace(`/h/${encodeURIComponent(hostId)}`)
      }
    }, IGNORED_BACK_MS)
  }, [])

  // The sheet's Copy and Discard both settle the phone's drafts, so none is offered back next time.
  const leaveSessionDroppingDrafts = useCallback(
    (drafts: readonly DirtyMarkdownDraft[]) => {
      for (const draft of drafts) {
        dropMarkdownTabDraft(draftScope, draft.tabId)
        scopeRef.current.tabApplication.forgetIndexedMarkdownDraft(draft.tabId)
      }
      leaveSession()
    },
    [draftScope, leaveSession]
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
      scopeRef.current.documents.setLeaveDrafts(dirtyDrafts)
    },
    [getDirtyMarkdownDrafts, holdLeaveForDictation, leaveSession]
  )

  useSessionLeaveGuard(dictationHoldsLeave ? holdLeaveForDictation : null)

  const discardMarkdownLocalContent = useCallback(
    (tab: Extract<MobileSessionTab, { type: 'markdown' }>) => {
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

  // Resolves true only when this save landed and nothing newer replaced it, so Leave can trust it.
  const saveMarkdownTab = useCallback(
    async (tab: Extract<MobileSessionTab, { type: 'markdown' }>): Promise<boolean> => {
      if (!client) {
        return false
      }
      const current = markdownDocs.get(tab.id)
      if (current?.status !== 'ready' || current.saving || !current.editable) {
        return false
      }
      if (markdownSaveInFlightRef.current.has(tab.id)) {
        return false
      }
      markdownSaveInFlightRef.current.add(tab.id)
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
      try {
        const response = await markdownTabSave.request(client, {
          worktree: `id:${scopeRef.current.route.worktreeId}`,
          tabId: tab.id,
          baseVersion: current.baseVersion,
          content: current.localContent
        })
        const result = markdownTabSave.interpret(response)
        if (scopeRef.current.markdownSaves.markdownSaveSeqRef.current.get(tab.id) !== saveSeq) {
          return false
        }
        const editedSince = editedDuringSaveRef.current.has(tab.id)
        setMarkdownDocs((prev) => {
          const existing = prev.get(tab.id)
          const revision =
            existing?.status === 'ready' ? existing.localRevision : current.localRevision
          // Edits typed while this save was sending stay a dirty draft on top of what landed.
          const localContent =
            editedSince && existing?.status === 'ready' ? existing.localContent : result.content
          return new Map(prev).set(tab.id, {
            localRevision: (revision ?? 0) + 1,
            status: 'ready',
            content: result.content,
            localContent,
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
        dropMarkdownTabDraft(draftScope, tab.id)
        scopeRef.current.tabApplication.forgetIndexedMarkdownDraft(tab.id)
        scopeRef.current.feedback.showToast(translate('session.useMarkdownActions.saved', 'Saved'))
        return true
      } catch (error) {
        triggerError()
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
            saveError: message || translate('session.useMarkdownActions.saveFailed', 'Save failed')
          })
        })
        return false
      } finally {
        markdownSaveInFlightRef.current.delete(tab.id)
      }
    },
    [client, draftScope, markdownDocs, markdownSaveInFlightRef, setMarkdownDocs]
  )

  return {
    updateMarkdownLocalContent,
    copyMarkdownText,
    getDirtyMarkdownDrafts,
    canLeaveSession,
    leaveSession,
    leaveSessionDroppingDrafts,
    requestLeaveSession,
    discardMarkdownLocalContent,
    confirmDiscardMarkdown,
    saveMarkdownTab
  }
}
