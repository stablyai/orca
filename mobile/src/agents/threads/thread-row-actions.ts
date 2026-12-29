import { AlarmClockOff, Check, Undo2, type LucideIcon } from 'lucide-react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import type { Translate } from '../../i18n/mobile-i18n'
import { threadPlace, type RowThread } from './row-thread'
import type { ThreadSubject } from './thread-subject'

export type ThreadHandlers = Readonly<{
  onDone: (subject: ThreadSubject) => void
  onReopen: (subject: ThreadSubject) => void
  onWake: (subject: ThreadSubject) => void
  /** Asks first. */
  onDelete: (subject: ThreadSubject) => void
}>

type Offered = 'reopen' | 'wake' | 'done'

function offered(thread: RowThread): Offered[] {
  const place = threadPlace(thread)
  if (place === 'done') {
    return ['reopen']
  }
  const first: Offered[] = place === 'snoozed' ? ['wake'] : []
  // What still runs or waits on the user can't be finished with.
  return thread.running ? first : [...first, 'done']
}

const ICONS: Record<Offered, LucideIcon> = {
  reopen: Undo2,
  wake: AlarmClockOff,
  done: Check
}

const pressOf = (action: Offered, subject: ThreadSubject, handlers: ThreadHandlers) => () => {
  switch (action) {
    case 'reopen':
      return handlers.onReopen(subject)
    case 'wake':
      return handlers.onWake(subject)
    case 'done':
      return handlers.onDone(subject)
  }
}

function menuLabel(action: Offered, t: Translate): string {
  switch (action) {
    case 'reopen':
      return t('agents.threads.markNotDone', 'Mark as not done')
    case 'wake':
      return t('agents.threads.wakeNow', 'Wake now')
    case 'done':
      return t('agents.threads.markDone', 'Mark as done')
  }
}

/** A held row's or an open tab's own actions. Mark as done stays while what runs keeps it from being used. */
export function threadMenuActions(
  subject: ThreadSubject,
  handlers: ThreadHandlers,
  t: Translate,
  offline = false
): ActionSheetAction[] {
  const usable = offered(subject.thread)
  const shown: Offered[] = subject.thread.running ? [...usable, 'done'] : usable
  return shown.map((action) => ({
    id: action,
    label: menuLabel(action, t),
    icon: ICONS[action],
    disabled: offline || !usable.includes(action),
    status:
      usable.includes(action) || subject.waiting
        ? undefined
        : t('agents.threads.running', 'Running'),
    onPress: pressOf(action, subject, handlers)
  }))
}
