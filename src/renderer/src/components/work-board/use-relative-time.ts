import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'

// The revision is an argument so compiled memoization recomputes the words after a language switch.
function relativeTime(timestamp: number, now: number, _revision: number): string {
  return formatRelativeTime(timestamp, now)
}

export function useRelativeTime(timestamp: number, now: number): string {
  return relativeTime(timestamp, now, useUiLanguageRevision())
}
