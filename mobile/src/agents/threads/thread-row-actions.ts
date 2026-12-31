import { AlarmClockOff, Check, Clock, Undo2, type LucideIcon } from 'lucide-react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import type { FullSwipeAction } from '../../components/list/SwipeFullActions'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobilePalette } from '../../theme/mobile-theme'
import type { AgentListRow } from '../agent-list-rows'
import { threadPlace, type RowThread } from './row-thread'
import { rowThreadSubject, type ThreadSubject } from './thread-subject'

export type ThreadHandlers = Readonly<{
  onDone: (subject: ThreadSubject) => void
  onReopen: (subject: ThreadSubject) => void
  /** Opens the snooze times. */
  onSnooze: (subject: ThreadSubject) => void
  onWake: (subject: ThreadSubject) => void
  /** Asks first. */
  onDelete: (subject: ThreadSubject) => void
}>

type Offered = 'reopen' | 'wake' | 'snooze' | 'done'

/** In the order a swipe uncovers them; the last one is what a full swipe does. */
function offered(thread: RowThread): Offered[] {
  const place = threadPlace(thread)
  if (place === 'done') {
    return ['reopen']
  }
  const first = place === 'snoozed' ? 'wake' : 'snooze'
  // What still runs or waits on the user can't be finished with.
  return thread.running ? [first] : [first, 'done']
}

const ICONS: Record<Offered, LucideIcon> = {
  reopen: Undo2,
  wake: AlarmClockOff,
  snooze: Clock,
  done: Check
}

const pressOf = (action: Offered, subject: ThreadSubject, handlers: ThreadHandlers) => () => {
  switch (action) {
    case 'reopen':
      return handlers.onReopen(subject)
    case 'wake':
      return handlers.onWake(subject)
    case 'snooze':
      return handlers.onSnooze(subject)
    case 'done':
      return handlers.onDone(subject)
  }
}

export function threadSwipeActions(
  row: AgentListRow,
  handlers: ThreadHandlers,
  colors: MobilePalette,
  t: Translate
): FullSwipeAction[] {
  const subject = rowThreadSubject(row)
  if (!subject || row.offline) {
    return []
  }
  const labels: Record<Offered, string> = {
    reopen: t('agents.threads.notDone', 'Not done'),
    wake: t('agents.threads.wake', 'Wake'),
    snooze: t('agents.threads.snooze', 'Snooze'),
    done: t('agents.threads.done', 'Done')
  }
  return offered(subject.thread).map((action) => ({
    id: action,
    label: labels[action],
    accessibilityLabel: menuLabel(action, t),
    icon: ICONS[action],
    background: action === 'done' ? colors.mergeGreen : colors.answerCardRow,
    foreground: action === 'done' ? colors.onMergeGreen : colors.textPrimary,
    leaves: action !== 'snooze',
    onPress: pressOf(action, subject, handlers)
  }))
}

function menuLabel(action: Offered, t: Translate): string {
  switch (action) {
    case 'reopen':
      return t('agents.threads.markNotDone', 'Mark as not done')
    case 'wake':
      return t('agents.threads.wakeNow', 'Wake now')
    case 'snooze':
      return t('agents.threads.snooze', 'Snooze')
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
    ...(action === 'snooze' ? { navigates: true, closeBeforePress: true } : {}),
    onPress: pressOf(action, subject, handlers)
  }))
}
