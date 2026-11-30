import { useCallback } from 'react'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import {
  progressNoteAge,
  progressNoteClock,
  type ProgressNoteAgeParams
} from '../../../shared/orchestration/progress-note-age'

/** A progress note's age suffix in the UI language, e.g. "(note from 15:01, 4 minutes ago)";
 *  null while the note reads as current. Kept apart from the note so a row can truncate the note, never the age. */
export function localizedProgressNoteAge(
  t: Translate,
  intlLocale: string,
  params: ProgressNoteAgeParams
): string | null {
  const at = progressNoteAge(params)
  if (at === null) {
    return null
  }
  if (at === 'unknown') {
    return t('orchestration.progressNote.earlierSuffix', '(earlier note)')
  }
  return t('orchestration.progressNote.agedSuffix', '(note from {{clock}}, {{ago}})', {
    clock: progressNoteClock(at, params.now, intlLocale),
    // Never in the future: a remote host's clock can run ahead, and a just-enabled clock can lag.
    ago: formatUiRelativeTime(Math.min(0, at - params.now), intlLocale)
  })
}

/** The shown note's age suffix, kept current on the dock's existing 30 s label clock. The label is
 *  selected before React is told, so a tick that leaves it unchanged renders nothing. */
export function useProgressNoteAge(
  shown: boolean,
  params: Omit<ProgressNoteAgeParams, 'now'>
): string | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { updatedAt, midTurn, turnStartedAt } = params
  const select = useCallback(
    (now: number) =>
      shown
        ? localizedProgressNoteAge(t, intlLocale, { updatedAt, midTurn, turnStartedAt, now })
        : null,
    [shown, t, intlLocale, updatedAt, midTurn, turnStartedAt]
  )
  // A note with no time never changes its label, so it takes no tick.
  return useNowSnapshot(30_000, select, shown && updatedAt !== undefined && updatedAt !== null)
}
