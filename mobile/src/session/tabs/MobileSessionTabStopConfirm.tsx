import { useEffect, useRef, useState } from 'react'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionTab } from './mobile-session-tabs'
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
  closeTab: (tab: MobileSessionTab, closingTogether: readonly string[]) => Promise<unknown>,
  rows: readonly MobileSessionTabSummary[],
  activeTabId: string | null
) {
  const t = useMobileTranslation()
  // The confirm answers after the sheet has gone; a named tab may have started working, or closed, since.
  const latestRef = useRef({ rows, activeTabId })
  useEffect(() => {
    latestRef.current = { rows, activeTabId }
  })
  const stillFinished = (named: readonly MobileSessionTab[]) => {
    const finished = finishedMobileSessionTabs(
      latestRef.current.rows,
      latestRef.current.activeTabId
    )
    return named.filter((tab) => finished.some((row) => row.tab.id === tab.id))
  }
  // Kept after the confirm closes, so its words hold still while it slides away.
  const [stop, setStop] = useState<MobileSessionTabStop | null>(null)
  const [confirmedClose, setConfirmedClose] = useState<typeof closeTab | null>(null)
  const ask = (next: MobileSessionTabStop) => {
    setStop(next)
    setConfirmedClose(() => closeTab)
  }
  const title = stop?.title ?? ''
  const unsentToo = stop?.unsent
    ? t('session.tabsSheet.unsentToo', "Anything you haven't sent is deleted.")
    : ''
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
          message: unsentToo,
          confirm:
            count === 1
              ? t('session.bulkTabClose.confirm_one', 'Close {{count}} tab', { count })
              : t('session.bulkTabClose.confirm_other', 'Close {{count}} tabs', { count })
        }
      : stop?.kind === 'unsent'
        ? {
            title: t('session.tabsSheet.unsentTitle', 'Close this chat?'),
            message: t(
              'session.tabsSheet.unsent',
              "You have a message in {{title}} that you haven't sent. Closing the tab deletes it.",
              { title }
            ),
            confirm: t('session.tabMenu.closeTab', 'Close tab')
          }
        : {
            title: t('session.tabsSheet.stopTitle', 'Stop and close?'),
            message: [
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
              unsentToo
            ].filter(Boolean),
            confirm: t('session.tabsSheet.stopConfirm', 'Stop and close')
          }
  const confirm = (
    <ConfirmModal
      visible={confirmedClose !== null}
      title={copy.title}
      message={copy.message}
      confirmLabel={copy.confirm}
      destructive
      onConfirm={() => {
        const named = stop?.tabs ?? []
        const closing = stop?.kind === 'finished' ? stillFinished(named) : named
        const ids = closing.map((tab) => tab.id)
        void (async () => {
          for (const tab of closing) {
            // Closes go one by one; skip a finished tab that was opened or restarted meanwhile.
            if (stop?.kind === 'finished' && stillFinished([tab]).length === 0) {
              continue
            }
            await confirmedClose?.(tab, ids)
          }
        })()
      }}
      onCancel={() => setConfirmedClose(null)}
    />
  )
  return { ask, confirm }
}
