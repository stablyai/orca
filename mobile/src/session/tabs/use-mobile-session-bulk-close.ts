import type { MobileSessionGroups } from '../mobile-session-groups'
import { useEffect, useRef, useState } from 'react'
import {
  createBulkCloseSheetActions,
  createCloseWithBulkActions
} from './mobile-bulk-close-sheet-actions'
import type { RpcSuccess } from '../../transport/rpc/rpc-wire-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { mobileNativeChatHoldsUnsent } from '../native-chat/composer/drafts/mobile-native-chat-unsent'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import {
  findDataAccountRefusal,
  type DataAccountRefusal
} from '#shared/agent-launch/environment/managed-data-account-resume'
import { countMobileSessionDesktopTabs, mobileSessionTabStatus } from './mobile-session-tab-rows'
import { mobileSessionTabKeepsRunning, mobileSessionTabStopKind } from './mobile-session-tab-stop'
import { keepsClaudeAccounts } from '../native-chat/agent-session/mobile-structured-agent-session-host-support'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import { agentDotState } from '../../worktree/agent-lineage/agent-row-display'

type RefusedActivation = { activationKey: string; refusal: DataAccountRefusal }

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
  const { orphanedMarkdownTabIdsRef, keepsMarkdownDraft, applySessionTabs } = scope.tabApplication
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
  const [{ count: bulkCloseCount, stopping, unsent }, setBulkClosing] = useState({
    count: 0,
    stopping: 0,
    unsent: false
  })
  const [accountRefusal, setAccountRefusal] = useState<RefusedActivation | null>(null)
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
    message: [
      stopping > 0
        ? t(
            'session.bulkTabClose.stops',
            "{{count}} agents haven't finished. Closing stops them.",
            {
              count: stopping,
              defaultValue_one: "{{count}} agent hasn't finished. Closing stops it."
            }
          )
        : '',
      unsent ? t('session.tabsSheet.unsentToo', "Anything you haven't sent is deleted.") : ''
    ].filter(Boolean),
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
    keepsMarkdownDraft,
    activeSessionTabIdRef,
    switchSessionTab,
    closeSessionTab: (tab) => handleCloseSessionTab(tab, undefined, { ignoreMissing: true }),
    confirmBulkClose: (closing) =>
      new Promise<boolean>((resolve) => {
        const now = Date.now()
        setBulkClosing({
          // A split counts once, as the bar and the sheet count it.
          count: countMobileSessionDesktopTabs(closing.map((tab) => ({ tab }))),
          stopping: closing.filter((tab) => {
            const status = mobileSessionTabStatus(tab)
            return (
              status !== undefined &&
              mobileSessionTabStopKind(agentDotState(status, now)) !== null &&
              !mobileSessionTabKeepsRunning(client, tab)
            )
          }).length,
          unsent: closing.some((tab) => mobileNativeChatHoldsUnsent(scope.route, tab.id))
        })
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
  const activationKey = activePendingTerminalTab
    ? `${worktreeId}:${activePendingTerminalTab.id}:${activePendingTerminalTab.leafId ?? ''}`
    : null
  const pendingTerminalAccountRefusal =
    accountRefusal && accountRefusal.activationKey === activationKey ? accountRefusal.refusal : null
  const retryRefusedTerminal = () => {
    setAccountRefusal(null)
    void retryPendingTerminalRecovery()
  }
  // The terminal started, or another tab shows: opening this one again asks the computer afresh.
  if (accountRefusal && activeSessionTab && !pendingTerminalAccountRefusal) {
    setAccountRefusal(null)
  }
  const isPendingTerminalRecoveryParked =
    pendingTerminalRecoveryContextKey !== null &&
    pendingTerminalRecoveryContextKey === parkedPendingTerminalContext

  const activationRef = useRef({ attempt: 0, answer: Promise.resolve() })
  useEffect(() => {
    if (!client || connState !== 'connected' || !activePendingTerminalTab || !activationKey) {
      if (connState !== 'connected' || !activePendingTerminalTab) {
        pendingTerminalActivationAttemptRef.current = null
      }
      return
    }
    // A refused terminal starts again only by Try again, also after a reconnect.
    if (
      pendingTerminalAccountRefusal ||
      pendingTerminalActivationAttemptRef.current?.key === activationKey
    ) {
      return
    }
    // Pending server-owned tabs need activation to materialize their PTY handles.
    const attempt = { key: activationKey }
    pendingTerminalActivationAttemptRef.current = attempt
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
        if (pendingTerminalActivationAttemptRef.current !== attempt) {
          return
        }
        if (!response.ok) {
          pendingTerminalActivationAttemptRef.current = null
          const refusal = findDataAccountRefusal(response.error.message)
          if (refusal) {
            setAccountRefusal({ activationKey: attempt.key, refusal })
          }
          return
        }
        applySessionTabs((response as RpcSuccess).result as SessionTabsResult)
        scheduleDelayedAction(() => void fetchSessionTabs(), 300)
        scheduleDelayedAction(() => void fetchSessionTabs(), 1200)
      })
      .catch(() => {
        if (pendingTerminalActivationAttemptRef.current === attempt) {
          pendingTerminalActivationAttemptRef.current = null
        }
      })
    activationRef.current = { attempt: activationRef.current.attempt + 1, answer }
  }, [
    activePendingTerminalTab,
    activationKey,
    pendingTerminalAccountRefusal,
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
    pendingTerminalAccountRefusal,
    retryRefusedTerminal,
    retryPendingTerminalRecovery
  }
}
