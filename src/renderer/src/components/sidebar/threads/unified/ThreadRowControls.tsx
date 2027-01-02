import { AlarmClockOff, Pin, PinOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { SnoozeMenuButton } from '../snooze/SnoozeMenuButton'
import type { SidebarThread } from '../thread-record'
import { toggleSidebarThreadPin } from './pinned-threads'
import { DoneButton, RowActionButton } from './RowDoneButton'
import { useUnifiedThreads, type UnifiedThreadActions } from './unified-threads-store'

/** The buttons a listed thread shows on hover: Wake for a snoozed one, else Pin, Snooze and Done. */
export function ThreadRowControls({
  thread,
  title,
  archived,
  snoozed,
  snoozable,
  pinned = false,
  onTogglePin,
  running,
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
  pinned?: boolean
  onTogglePin?: () => void
  running: boolean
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
      {!archived ? (
        <RowActionButton
          label={pinned ? t('threads.unpin', 'Unpin thread') : t('threads.pin', 'Pin thread')}
          onAct={() =>
            onTogglePin
              ? onTogglePin()
              : toggleSidebarThreadPin(thread, useUnifiedThreads.getState().records)
          }
        >
          {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        </RowActionButton>
      ) : null}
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
      <DoneButton
        running={running}
        archived={archived}
        onArchive={() => (archived ? actions.restore(paneKey) : actions.archive(paneKey))}
      />
    </>
  )
}
