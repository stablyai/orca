import type { Translate } from '@/i18n/use-translate'
import type { ThreadMark } from './thread-mark'

/** A mark in one or two words; the loader and the unread dot need none. */
export function threadMarkWords(
  mark: ThreadMark,
  t: Translate
): [words: string, className: string] | null {
  switch (mark) {
    case 'working':
    case 'unread':
    case 'idle':
      return null
    case 'monitoring':
      return [t('sidebar.cardSlot.monitoring', 'Monitoring'), 'text-agent-working-text']
    case 'waiting':
    case 'blocked':
    case 'permission':
      return [t('sidebar.cardSlot.needsYou', 'Needs you'), 'text-agent-question-text']
    case 'limited':
      return [t('threads.limited', 'Limited'), 'text-agent-question-text']
    case 'failed':
      return [t('sidebar.cardSlot.failed', 'Failed'), 'text-destructive']
    case 'done':
      return [
        t('auto.components.activity.ActivityPrototypePage.state.done', 'Done'),
        'text-emerald-700 dark:text-emerald-400'
      ]
    case 'interrupted':
      return [
        t('components.native-chat.subagents.stateHeading.stopped', 'Stopped'),
        'text-muted-foreground'
      ]
    case 'unverifiable':
      return [
        t('auto.components.activity.ActivityPrototypePage.state.unverifiable', 'No recent update'),
        'text-amber-700 dark:text-amber-400'
      ]
    case 'unconfirmed':
      return [t('threads.unconfirmed', 'Unconfirmed'), 'text-amber-700 dark:text-amber-400']
  }
}
