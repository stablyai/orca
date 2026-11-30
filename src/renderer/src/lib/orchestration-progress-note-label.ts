import { useState } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  progressNoteClock,
  progressNoteTime
} from '../../../shared/orchestration/progress-note-age'

/** A progress note's suffix in the UI language, e.g. "(note from 15:01)": an absolute time, so it
 *  stays true without a clock. The date shows unless the note is from the day this row mounted. */
export function useProgressNoteAge(updatedAt: number | null | undefined): string {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [mountedAt] = useState(Date.now)
  const at = progressNoteTime(updatedAt)
  return at === null
    ? t('orchestration.progressNote.earlierSuffix', '(earlier note)')
    : t('orchestration.progressNote.fromSuffix', '(note from {{clock}})', {
        clock: progressNoteClock(at, mountedAt, intlLocale)
      })
}
