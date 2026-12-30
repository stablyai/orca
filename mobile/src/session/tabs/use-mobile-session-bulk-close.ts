import type { MobileSessionGroups } from '../mobile-session-groups'
import { useEffect, useState } from 'react'
import {
  createBulkCloseSheetActions,
  createCloseWithBulkActions
} from './mobile-bulk-close-sheet-actions'
import type { RpcSuccess } from '../../transport/rpc/rpc-wire-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { activateMobileSessionTab } from './mobile-session-tab-activation'
import {
  findDataAccountRefusal,
  isFinalDataAccountRefusal,
  type DataAccountRefusal
} from '../../../../src/shared/agent-launch/environment/managed-data-account-resume'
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
  const [accountRefusal, setAccountRefusal] = useState<{
    activationKey: string
    refusal: DataAccountRefusal
  } | null>(null)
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
  const pendingActivationKey = activePendingTerminalTab
    ? `${worktreeId}:${activePendingTerminalTab.id}:${activePendingTerminalTab.leafId ?? ''}`
    : null
  const pendingTerminalAccountRefusal =
    accountRefusal && accountRefusal.activationKey === pendingActivationKey
      ? accountRefusal.refusal
      : null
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

  useEffect(() => {
    if (
      !client ||
      connState !== 'connected' ||
      !activePendingTerminalTab ||
      !pendingActivationKey
    ) {
      if (connState !== 'connected' || !activePendingTerminalTab) {
        pendingTerminalActivationAttemptRef.current = null
      }
      return
    }
    // A refused terminal starts again only by Try again, also after a reconnect.
    if (
      pendingTerminalAccountRefusal ||
      pendingTerminalActivationAttemptRef.current?.key === pendingActivationKey
    ) {
      return
    }
    // Pending server-owned tabs need activation to materialize their PTY handles.
    const attempt = { key: pendingActivationKey }
    pendingTerminalActivationAttemptRef.current = attempt
    void activateMobileSessionTab(client, {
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
            const final = isFinalDataAccountRefusal(response.error.data)
            setAccountRefusal({ activationKey: attempt.key, refusal: { ...refusal, final } })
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
  }, [
    activePendingTerminalTab,
    pendingActivationKey,
    pendingTerminalAccountRefusal,
    applySessionTabs,
    client,
    connState,
    fetchSessionTabs,
    scheduleDelayedAction,
    worktreeId
  ])
  return {
    bulkCloseActions,
    bulkCloseConfirm,
    closeWithBulkActions,
    visibleTabs,
    activeMarkdownTab,
    activeFileTab,
    activeBrowserTab,
    activePendingTerminalTab,
    isPendingTerminalRecoveryParked,
    pendingTerminalAccountRefusal,
    retryRefusedTerminal,
    retryPendingTerminalRecovery
  }
}
