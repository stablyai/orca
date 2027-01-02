// Whether a memoized inbox row can skip a render: the entry fields its row draws are unchanged.
import type { ActivityInboxEntry } from './activity-inbox-entries'

export function sameActivityInboxEntry(a: ActivityInboxEntry, b: ActivityInboxEntry): boolean {
  if (a === b) {
    return true
  }
  if (a.kind !== b.kind || a.key !== b.key || a.at !== b.at || a.gone !== b.gone) {
    return false
  }
  if (a.kind !== 'access' && b.kind !== 'access' && a.read !== b.read) {
    return false
  }
  switch (a.kind) {
    case 'agent':
      return (
        b.kind === 'agent' &&
        a.thread === b.thread &&
        a.ask === b.ask &&
        a.todo === b.todo &&
        a.running === b.running &&
        a.liveOnly === b.liveOnly &&
        a.bot === b.bot
      )
    case 'item':
      return b.kind === 'item' && a.bot === b.bot && a.item === b.item && a.todo === b.todo
    case 'access':
      return b.kind === 'access' && a.request === b.request && a.bot === b.bot
  }
}
