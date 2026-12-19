import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { Keyboard, Platform } from 'react-native'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useSessionLeaveGuard } from '../../session/session-leave-guard'
import { markdownTabSave } from './mobile-markdown-tab-operations'
import { dropMarkdownTabDraft } from '../../drafts/document-edit-draft-rows'
import { triggerError, triggerSelection } from '../../platform/haptics/haptics'
import type { DirtyMarkdownDraft } from './session-document-state'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { MobileSessionDiffCommentsModel } from '../../source-control/review/review-notes/use-mobile-session-diff-comments'

// Depend on the action’s narrow scope so Back behavior can be tested without constructing the whole session model.
export type MobileSessionMarkdownActionsScope = Pick<
  MobileSessionDiffCommentsModel,
  | 'hostId'
  | 'worktreeId'
  | 'router'
  | 'standalone'
  | 'client'
  | 'sessionTabs'
  | 'setMarkdownDocs'
  | 'markdownDocs'
  | 'setDiscardMarkdownTarget'
  | 'discardMarkdownTarget'
  | 'setLeaveDrafts'
  | 'markdownSaveSeqRef'
  | 'markdownSaveInFlightRef'
  | 'showToast'
  | 'readMarkdownTab'
  | 'dictationLeaveHold'
> &
  Partial<
    Pick<
      MobileSessionDiffCommentsModel,
      'orphanedMarkdownTabIdsRef' | 'discardOrphanedMarkdownDraft' | 'forgetIndexedMarkdownDraft'
    >
  >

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

export function useMobileSessionMarkdownActions(scope: MobileSessionMarkdownActionsScope) {
  const t = useMobileTranslation()
  const { client, sessionTabs, setMarkdownDocs, markdownDocs, markdownSaveInFlightRef } = scope
  const { hold: holdLeaveForDictation, holdsLeave: dictationHoldsLeave } = scope.dictationLeaveHold
  const clipboard = useClipboardWriter()
  const executionHost = useWorkspaceExecutionHost()
  const draftScope = useMemo(
    () => ({ hostId: scope.hostId, executionHost, worktreeId: scope.worktreeId }),
    [executionHost, scope.hostId, scope.worktreeId]
  )
  const scopeRef = useRef(scope)
  useLayoutEffect(() => {
    scopeRef.current = scope
  })
  // Tabs typed in while their save was on the wire: that save must not claim the newer text.
  const editedDuringSaveRef = useRef(new Set<string>())
  const updateMarkdownLocalContent = useCallback(
    (tabId: string, content: string) => {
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
        scopeRef.current.showToast(
          translate('session.useMarkdownActions.copyFailed', "Couldn't copy"),
          1500
        )
        return
      }
      scopeRef.current.showToast(copied)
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

  const leaveSession = useCallback(() => {
    const s = scopeRef.current
    // A standalone session has no list beneath; the page's Back hands the exit to the shell.
    if (s.router.canGoBack() || s.standalone) {
      s.router.back()
      return
    }
    // Why: Android back can fire at the root route; replace avoids React Navigation's dev-only GO_BACK warning.
    s.router.replace(`/h/${s.hostId}`)
  }, [])

  // The sheet's Copy and Discard both settle the phone's drafts, so none is offered back next time.
  const leaveSessionDroppingDrafts = useCallback(
    (drafts: readonly DirtyMarkdownDraft[]) => {
      for (const draft of drafts) {
        dropMarkdownTabDraft(draftScope, draft.tabId)
        scopeRef.current.forgetIndexedMarkdownDraft?.(draft.tabId)
      }
      leaveSession()
    },
    [draftScope, leaveSession]
  )

  const requestLeaveSession = useCallback(() => {
    if (holdLeaveForDictation()) {
      return
    }
    const dirtyDrafts = getDirtyMarkdownDrafts()
    if (dirtyDrafts.length === 0) {
      leaveSession()
      return
    }
    Keyboard.dismiss()
    scopeRef.current.setLeaveDrafts(dirtyDrafts)
  }, [getDirtyMarkdownDrafts, holdLeaveForDictation, leaveSession])

  // Native always claims Back to avoid root exit; the web shell already pops, so only dirty drafts and dictation need a claim.
  const hasDirtyDraft = getDirtyMarkdownDrafts().length > 0
  useBackClaim(
    Platform.OS === 'web' && !hasDirtyDraft && !dictationHoldsLeave
      ? null
      : () => {
          requestLeaveSession()
          return true
        }
  )
  useSessionLeaveGuard(dictationHoldsLeave ? holdLeaveForDictation : null)

  const discardMarkdownLocalContent = useCallback(
    (tab: Extract<MobileSessionTab, { type: 'markdown' }>) => {
      const current = markdownDocs.get(tab.id)
      if (current?.status !== 'ready') {
        return
      }
      if (!current.isDirty) {
        if (!scopeRef.current.orphanedMarkdownTabIdsRef?.current.has(tab.id)) {
          void scopeRef.current.readMarkdownTab(tab)
        }
        return
      }
      Keyboard.dismiss()
      scopeRef.current.setDiscardMarkdownTarget(tab)
    },
    [markdownDocs]
  )

  const confirmDiscardMarkdown = useCallback(() => {
    const s = scopeRef.current
    const target = s.discardMarkdownTarget
    s.setDiscardMarkdownTarget(null)
    if (!target) {
      return
    }
    if (s.orphanedMarkdownTabIdsRef?.current.has(target.id) && s.discardOrphanedMarkdownDraft) {
      void s.discardOrphanedMarkdownDraft(target.id).then((ok) => ok || triggerError())
      return
    }
    dropMarkdownTabDraft(draftScope, target.id)
    s.forgetIndexedMarkdownDraft?.(target.id)
    void s.readMarkdownTab(target)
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
      const saveSeq = (scopeRef.current.markdownSaveSeqRef.current.get(tab.id) ?? 0) + 1
      scopeRef.current.markdownSaveSeqRef.current.set(tab.id, saveSeq)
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
          worktree: `id:${scopeRef.current.worktreeId}`,
          tabId: tab.id,
          baseVersion: current.baseVersion,
          content: current.localContent
        })
        const result = markdownTabSave.interpret(response)
        if (scopeRef.current.markdownSaveSeqRef.current.get(tab.id) !== saveSeq) {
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
        scopeRef.current.markdownSaveSeqRef.current.delete(tab.id)
        if (editedSince) {
          return false
        }
        // The reader may be gone by now (another tab is showing), so the saved edits leave the store here.
        dropMarkdownTabDraft(draftScope, tab.id)
        scopeRef.current.forgetIndexedMarkdownDraft?.(tab.id)
        scopeRef.current.showToast(translate('session.useMarkdownActions.saved', 'Saved'))
        return true
      } catch (error) {
        triggerError()
        const message = markdownSaveErrorMessage(error)
        if (scopeRef.current.markdownSaveSeqRef.current.get(tab.id) !== saveSeq) {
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
    leaveSession,
    leaveSessionDroppingDrafts,
    requestLeaveSession,
    discardMarkdownLocalContent,
    confirmDiscardMarkdown,
    saveMarkdownTab
  }
}

export type MobileSessionMarkdownActionsModel = MobileSessionDiffCommentsModel &
  ReturnType<typeof useMobileSessionMarkdownActions>
