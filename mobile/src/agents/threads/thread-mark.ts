import type { Translate } from '../../i18n/mobile-i18n'
import type { AgentListRow } from '../agent-list-rows'
import type { AgentRowSlot } from '../agent-row-slot'
import { threadPlace } from './row-thread'

type ThreadMark = 'snoozed' | 'done' | 'woke'

/** The mark a Threads row draws in place of its agent's state. */
export function threadMark(row: AgentListRow, slot: AgentRowSlot | undefined): ThreadMark | null {
  const place = slot ? threadPlace(row.thread) : 'open'
  return place === 'open' ? (slot === 'woke' ? slot : null) : place
}

/** What a screen reader hears for it. `until` is when a snooze ends. */
export function spokenThreadMark(mark: ThreadMark, until: string, t: Translate): string {
  if (mark === 'woke') {
    return t('agents.threads.wokeFrom', 'Woke from snooze')
  }
  if (mark === 'done') {
    return t('agents.threads.done', 'Done')
  }
  return until
    ? t('agents.threads.snoozedUntil', 'Snoozed until {{when}}', { when: until })
    : t('agents.sections.snoozed', 'Snoozed')
}
