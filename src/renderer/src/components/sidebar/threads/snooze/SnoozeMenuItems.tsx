import { useState, type ComponentType, type ReactNode } from 'react'
import { captureThreadMenuTarget } from '../unified/thread-menu-target'
import { useTranslate } from '@/i18n/use-translate'
import { requestCustomSnooze } from './custom-snooze-request'
import { snoozeChoices } from './snooze-presets'

/** The choices of every snooze menu. */
export function SnoozeMenuItems({
  Item,
  Separator,
  paneKey,
  target,
  title,
  onSnooze
}: {
  Item: ComponentType<{ onSelect?: () => void; children: ReactNode }>
  Separator: ComponentType
  paneKey: string
  target?: ReturnType<typeof captureThreadMenuTarget> | null
  /** The thread's. */
  title: string
  onSnooze: (until: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [{ opened, guard, snooze }] = useState(() => ({
    opened: new Date(),
    guard: target ?? captureThreadMenuTarget(paneKey),
    snooze: onSnooze
  }))
  const choose = (until: number | null) => {
    if (until !== null) {
      guard.snooze(() => snooze(until))
    }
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
