import { useState, type ComponentType, type ReactNode } from 'react'
import { toast } from 'sonner'
import { useUnifiedThreads } from '../unified/unified-threads-store'
import { useTranslate } from '@/i18n/use-translate'
import { requestCustomSnooze } from './custom-snooze-request'
import { snoozeChoices } from './snooze-presets'
import { hasNewMessage, type SavedThread } from '../thread-record'

/** The CLI can first report a provider session while its turn's picker is open. */
function sameTarget(original: SavedThread, latest: SavedThread): boolean {
  return (
    original.key === latest.key ||
    (!original.chat &&
      !latest.chat &&
      !original.provider &&
      !!latest.provider &&
      !!original.turn &&
      original.pane === latest.pane &&
      original.host === latest.host &&
      original.workspace === latest.workspace &&
      original.agent === latest.agent)
  )
}

/** The choices of every snooze menu. */
export function SnoozeMenuItems({
  Item,
  Separator,
  paneKey,
  title,
  onSnooze
}: {
  Item: ComponentType<{ onSelect?: () => void; children: ReactNode }>
  Separator: ComponentType
  paneKey: string
  /** The thread's. */
  title: string
  onSnooze: (until: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const current = () => useUnifiedThreads.getState().records.get(paneKey)
  // Keep the target and its attention state from when the menu opened.
  const [{ opened, original, snooze }] = useState(() => ({
    opened: new Date(),
    original: current(),
    snooze: onSnooze
  }))
  const choose = (until: number | null) => {
    if (until === null) {
      return
    }
    const latest = current()
    if (
      !original ||
      !latest ||
      !sameTarget(original, latest) ||
      hasNewMessage(latest, original) ||
      original.turn !== latest.turn ||
      original.completionAt !== latest.completionAt
    ) {
      toast.error(t('threads.changed', 'The thread changed. Try again.'))
      return
    }
    snooze(until)
  }
  return (
    <>
      {snoozeChoices(opened, t).map(({ label, until }) => (
        <Item key={label} onSelect={() => choose(until(new Date()))}>
          {label}
        </Item>
      ))}
      <Separator />
      <Item onSelect={() => void requestCustomSnooze(title).then(choose)}>
        {t('threads.snooze.pick', 'Pick a time…')}
      </Item>
    </>
  )
}
