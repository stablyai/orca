import { useEffect, useRef, useState } from 'react'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionGroups } from '../mobile-session-groups'
import { SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import { finishedMobileSessionTabs } from './mobile-session-tabs-sheet-sections'
import type { MobileSessionTabStop } from './mobile-session-tab-stop'

export {
  mobileSessionTabStopPrompt,
  useMobileSessionKeepRunningOnClose,
  type MobileSessionTabStop
} from './mobile-session-tab-stop'

/** The confirm for a close that asks first; `ask` opens it, confirming closes every tab named. */
export function useMobileSessionTabStopConfirm(
  controller: Pick<MobileSessionGroups, 'closeActions' | 'connection' | 'tabState'>,
  rows: readonly MobileSessionTabSummary[]
) {
  const t = useMobileTranslation()
  const { activeSessionTabId: activeTabId, sessionTabsRef } = controller.tabState
  // The confirm answers after the sheet has gone; a named tab may have started working, or closed, since.
  const latestRef = useRef({ rows, activeTabId })
  useEffect(() => {
    latestRef.current = { rows, activeTabId }
  })
  const stillFinished = (tabIds: readonly string[]) =>
    finishedMobileSessionTabs(latestRef.current.rows, latestRef.current.activeTabId)
      .filter((row) => tabIds.includes(row.tab.id))
      .map((row) => row.tab)
  // Kept after the confirm closes, so its words hold still while it slides away.
  const [stop, setStop] = useState<MobileSessionTabStop | null>(null)
  const [open, setOpen] = useState(false)
  const ask = (next: MobileSessionTabStop) => {
    setStop(next)
    setOpen(true)
  }
  const title = stop?.title ?? ''
  const count = stop?.tabs.length ?? 0
  const copy =
    stop?.kind === 'finished'
      ? {
          title:
            count === 1
              ? t('session.tabsSheet.closeFinishedTitle_one', 'Close {{count}} finished tab?', {
                  count
                })
              : t('session.tabsSheet.closeFinishedTitle_other', 'Close {{count}} finished tabs?', {
                  count
                }),
          message: undefined,
          confirm:
            count === 1
              ? t('session.bulkTabClose.confirm_one', 'Close {{count}} tab', { count })
              : t('session.bulkTabClose.confirm_other', 'Close {{count}} tabs', { count })
        }
      : {
          title: t('session.tabsSheet.stopTitle', 'Stop and close?'),
          message:
            stop?.kind === 'waiting'
              ? t(
                  'session.tabsSheet.stopWaiting',
                  '{{title}} is waiting for you. Closing the tab stops it.',
                  { title }
                )
              : t(
                  'session.tabsSheet.stopWorking',
                  '{{title}} is still working. Closing the tab stops it.',
                  { title }
                ),
          confirm: t('session.tabsSheet.stopConfirm', 'Stop and close')
        }
  const confirm = (
    <ConfirmModal
      visible={open}
      title={copy.title}
      message={copy.message}
      confirmLabel={copy.confirm}
      destructive
      onConfirm={() => {
        const canMatchTerminal = controller.connection.hostCapabilities?.includes(
          SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY
        )
        const named = stop?.tabs ?? []
        const closing =
          stop?.kind === 'finished' ? stillFinished(named.map((tab) => tab.id)) : named
        const ids = closing.map((tab) => tab.id)
        void (async () => {
          for (const tab of closing) {
            // Closes go one by one; skip a finished tab that was opened or restarted meanwhile.
            if (stop?.kind === 'finished' && stillFinished([tab.id]).length === 0) {
              continue
            }
            // A pane can restart in place while the question is open. Guard the round trip too.
            const live = sessionTabsRef.current.find((candidate) => candidate.id === tab.id)
            if (
              !live ||
              (tab.type === 'terminal' &&
                (live.type !== 'terminal' || live.terminal !== tab.terminal)) ||
              (tab.type === 'agent-session' &&
                (live.type !== 'agent-session' || live.sessionId !== tab.sessionId))
            ) {
              continue
            }
            await controller.closeActions.handleCloseSessionTab(tab, ids, {
              expectedTerminal:
                canMatchTerminal && tab.type === 'terminal'
                  ? (tab.terminal ?? undefined)
                  : undefined
            })
          }
        })()
      }}
      onCancel={() => setOpen(false)}
    />
  )
  return { ask, confirm }
}
