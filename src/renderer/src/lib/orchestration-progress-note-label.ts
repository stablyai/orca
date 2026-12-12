import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  progressNoteClock,
  progressNoteTime
} from '../../../shared/orchestration/progress-note-age'

/** A progress note's suffix in the UI language, e.g. "(note from Nov 29 15:01)": an absolute date
 *  and time, so it stays true without a clock, overnight included. */
export function useProgressNoteAge(updatedAt: number | null | undefined): string {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const at = progressNoteTime(updatedAt)
  return at === null
    ? t('orchestration.progressNote.earlierSuffix', '(earlier note)')
    : t('orchestration.progressNote.fromSuffix', '(note from {{clock}})', {
        clock: progressNoteClock(at, null, intlLocale)
      })
}
