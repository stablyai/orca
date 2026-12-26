import type { MobileSessionGroups } from '../mobile-session-groups'
import { useEffect, useRef, useState } from 'react'
import {
  createBulkCloseSheetActions,
  createCloseWithBulkActions
} from './mobile-bulk-close-sheet-actions'
import type { RpcSuccess } from '../../transport/rpc/rpc-wire-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import { keepsClaudeAccounts } from '../native-chat/agent-session/mobile-structured-agent-session-host-support'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'

export function useMobileSessionBulkClose(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'documents'
    | 'selection'
    | 'feedback'
    | 'tabApplication'
    | 'tabReconciliation'
    | 'tabSwitching'
    | 'closeActions'
    | 'hostFeatures'
  >
) {
  const t = useMobileTranslation()
  const { worktreeId } = scope.route
  const { client, connState } = scope.connection
  const { sessionTabs, sessionTabsRef, activeSessionTabIdRef } = scope.tabState
  const { markdownDocsRef } = scope.documents
  const { orphanedMarkdownTabIdsRef, applySessionTabs } = scope.tabApplication
  const { pendingTerminalActivationAttemptRef, activeSessionTab } = scope.selection
  const { scheduleDelayedAction } = scope.feedback
  const {
    fetchSessionTabs,
    pendingTerminalRecoveryContextKey,
    parkedPendingTerminalContext,
    retryPendingTerminalRecovery
  } = scope.tabReconciliation
  const { switchSessionTab } = scope.tabSwitching
  const { handleCloseSessionTab } = scope.closeActions
  const [answerBulkClose, setAnswerBulkClose] = useState<((confirmed: boolean) => void) | null>(
    null
  )
  // Kept once answered, so the confirm's words hold still while it slides away.
  const [bulkCloseCount, setBulkCloseCount] = useState(0)
  const resolveBulkCloseConfirm = (confirmed: boolean) => {
    answerBulkClose?.(confirmed)
    setAnswerBulkClose(null)
  }
  const bulkCloseConfirm = {
    visible: answerBulkClose !== null,
    title:
      bulkCloseCount === 1
        ? t('session.bulkTabClose.titleOthers_one', 'Close {{count}} other tab?', {
            count: bulkCloseCount
          })
        : t('session.bulkTabClose.titleOthers_other', 'Close {{count}} other tabs?', {
            count: bulkCloseCount
          }),
    confirmLabel:
      bulkCloseCount === 1
        ? t('session.bulkTabClose.confirm_one', 'Close {{count}} tab', { count: bulkCloseCount })
        : t('session.bulkTabClose.confirm_other', 'Close {{count}} tabs', {
            count: bulkCloseCount
          }),
    destructive: true,
    onConfirm: () => resolveBulkCloseConfirm(true),
    onCancel: () => resolveBulkCloseConfirm(false)
  }
  const bulkCloseActions = createBulkCloseSheetActions({
    sessionTabsRef,
    markdownDocsRef,
    orphanedMarkdownTabIdsRef,
    activeSessionTabIdRef,
    switchSessionTab,
    closeSessionTab: (tab) => handleCloseSessionTab(tab, undefined, { ignoreMissing: true }),
    confirmBulkClose: (count) =>
      new Promise<boolean>((resolve) => {
        setBulkCloseCount(count)
        setAnswerBulkClose(() => resolve)
      })
  })
  const closeWithBulkActions = createCloseWithBulkActions(handleCloseSessionTab, bulkCloseActions)

  const visibleTabs: MobileSessionTab[] = sessionTabs
  const activeMarkdownTab = activeSessionTab?.type === 'markdown' ? activeSessionTab : null
  const activeFileTab = activeSessionTab?.type === 'file' ? activeSessionTab : null
  const activeBrowserTab = activeSessionTab?.type === 'browser' ? activeSessionTab : null
  const activePendingTerminalTab =
    activeSessionTab?.type === 'terminal' && typeof activeSessionTab.terminal !== 'string'
      ? activeSessionTab
      : null
  const isPendingTerminalRecoveryParked =
    pendingTerminalRecoveryContextKey !== null &&
    pendingTerminalRecoveryContextKey === parkedPendingTerminalContext

  const activationRef = useRef({ attempt: 0, answer: Promise.resolve() })
  const activationKey = `${worktreeId}:${activePendingTerminalTab?.id}:${activePendingTerminalTab?.leafId ?? ''}`
  useEffect(() => {
    if (!client || connState !== 'connected' || !activePendingTerminalTab) {
      if (connState !== 'connected' || !activePendingTerminalTab) {
        pendingTerminalActivationAttemptRef.current = null
      }
      return
    }
    if (pendingTerminalActivationAttemptRef.current === activationKey) {
      return
    }
    // Pending server-owned tabs need activation to materialize their PTY handles.
    pendingTerminalActivationAttemptRef.current = activationKey
    const answer = activateMobileSessionTab(client, {
      worktree: `id:${worktreeId}`,
      tabId: activePendingTerminalTab.id,
      leafId: activePendingTerminalTab.leafId,
      notifyClients: false,
      navigation: 'caller',
      intent: 'user'
    })
      .then((response) => {
        // A route reset or another attempt replaced this one; its tabs belong to that older route.
        if (pendingTerminalActivationAttemptRef.current !== activationKey) {
          return
        }
        if (!response.ok) {
          pendingTerminalActivationAttemptRef.current = null
          return
        }
        applySessionTabs((response as RpcSuccess).result as SessionTabsResult)
        scheduleDelayedAction(() => void fetchSessionTabs(), 300)
        scheduleDelayedAction(() => void fetchSessionTabs(), 1200)
      })
      .catch(() => {
        if (pendingTerminalActivationAttemptRef.current === activationKey) {
          pendingTerminalActivationAttemptRef.current = null
        }
      })
    activationRef.current = { attempt: activationRef.current.attempt + 1, answer }
  }, [
    activationKey,
    activePendingTerminalTab,
    applySessionTabs,
    client,
    connState,
    fetchSessionTabs,
    scheduleDelayedAction,
    worktreeId
  ])
  // The attempt on this tab the host answered, 0 before: only then can it say what it made of it.
  const [answeredAttempt, setAnsweredAttempt] = useState(0)
  const connected = connState === 'connected'
  const { agentSessionHostSupport } = scope.hostFeatures
  const asksAccount = keepsClaudeAccounts(agentSessionHostSupport, activePendingTerminalTab)
  useEffect(() => {
    if (!asksAccount || !connected) {
      return
    }
    let current = true
    const { attempt, answer } = activationRef.current
    void answer.then(() => {
      if (current) {
        setAnsweredAttempt(attempt)
      }
    })
    return () => {
      current = false
    }
  }, [activePendingTerminalTab, asksAccount, client, connected])
  useEffect(() => () => setAnsweredAttempt(0), [activationKey, asksAccount, client, connected])
  return {
    bulkCloseActions,
    bulkCloseConfirm,
    closeWithBulkActions,
    visibleTabs,
    activeMarkdownTab,
    activeFileTab,
    activeBrowserTab,
    activePendingTerminalTab,
    pendingTerminalAnswer: answeredAttempt,
    isPendingTerminalRecoveryParked,
    retryPendingTerminalRecovery
  }
}
