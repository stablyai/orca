import { AlarmClockOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { SnoozeMenuButton } from '../snooze/SnoozeMenuButton'
import type { SidebarThread } from '../thread-record'
import { DoneButton, RowActionButton } from './RowDoneButton'
import type { UnifiedThreadActions } from './unified-threads-store'

/** The buttons a listed thread shows on hover: Wake for a snoozed one, else Snooze and Done. */
export function ThreadRowControls({
  thread,
  title,
  archived,
  snoozed,
  snoozable,
  canChangeDone,
  woke,
  actions,
  snoozeOpen,
  onSnoozeOpenChange
}: {
  thread: SidebarThread
  title: string
  archived: boolean
  snoozed: boolean
  snoozable: boolean
  canChangeDone: boolean
  woke: boolean
  actions: UnifiedThreadActions
  snoozeOpen: boolean
  onSnoozeOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { paneKey } = thread
  if (snoozed) {
    return (
      <RowActionButton
        label={t('threads.snooze.wake', 'Wake thread')}
        onAct={() => actions.wake(paneKey)}
      >
        <AlarmClockOff className="size-3.5" />
      </RowActionButton>
    )
  }
  return (
    <>
      {snoozable && !archived ? (
        <SnoozeMenuButton
          paneKey={paneKey}
          open={snoozeOpen}
          onOpenChange={onSnoozeOpenChange}
          title={title}
          onSnooze={(until) => void actions.snooze(thread, until)}
          woke={woke}
        />
      ) : null}
      {canChangeDone ? (
        <DoneButton
          archived={archived}
          onArchive={() => (archived ? actions.restore(paneKey) : actions.archive(paneKey))}
        />
      ) : null}
    </>
  )
}
