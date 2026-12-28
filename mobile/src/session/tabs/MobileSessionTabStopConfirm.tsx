import { useEffect, useRef, useState } from 'react'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionGroups } from '../mobile-session-groups'
import { SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import { finishedMobileSessionTabs } from './mobile-session-tabs-sheet-sections'
import type { MobileSessionTabStop } from './mobile-session-tab-stop'

export {
  mobileSessionTabStopPrompt,
  useMobileSessionKeepRunningOnClose,
  type MobileSessionTabStop
} from './mobile-session-tab-stop'

/** Confirm the tabs that still match the original close request. */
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
  const finishedIds = () => {
    const { rows, activeTabId } = latestRef.current
    return new Set(finishedMobileSessionTabs(rows, activeTabId).map((row) => row.tab.id))
  }
  // Kept after the confirm closes, so its words hold still while it slides away.
  const [stop, setStop] = useState<MobileSessionTabStop | null>(null)
  const [open, setOpen] = useState(false)
  const { stopTarget, unavailable, hostMatches } = controller.closeActions.matching
  const canClose = (tab: MobileSessionTab) => tab.type !== 'terminal' || Boolean(stopTarget(tab))
  const ask = (next: MobileSessionTabStop) => {
    if (next.kind !== 'finished' && !next.tabs.some(canClose)) {
      unavailable()
      return
    }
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
        const finished = stop?.kind === 'finished'
        const includeHandle =
          finished &&
          controller.connection.hostCapabilities?.includes(
            SESSION_TABS_CONTINUE_TERMINAL_IN_CHAT_RUNTIME_CAPABILITY
          )
        const named = stop?.tabs ?? []
        // Keep the original identities even when a replacement has also finished.
        const eligible = finished && finishedIds()
        const closing = eligible
          ? named.filter((tab) => eligible.has(tab.id))
          : named.filter(canClose)
        if (!finished && closing.length !== named.length) {
          unavailable()
        }
        const probing = !finished && hostMatches === undefined
        const ids = closing.map((tab) => tab.id)
        void (async () => {
          for (const tab of closing) {
            // Closes go one by one; skip a finished tab that was opened or restarted meanwhile.
            if (finished && !finishedIds().has(tab.id)) {
              continue
            }
            const closed = await controller.closeActions.handleCloseSessionTab(tab, ids, {
              confirmedStop: !finished,
              expectedTerminal:
                includeHandle && tab.type === 'terminal' ? (tab.terminal ?? undefined) : undefined
            })
            if (!closed && probing && sessionTabsRef.current.some((row) => row.id === tab.id)) {
              break
            }
          }
        })()
      }}
      onCancel={() => setOpen(false)}
    />
  )
  return { ask, confirm }
}
