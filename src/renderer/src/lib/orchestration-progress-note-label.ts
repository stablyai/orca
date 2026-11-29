import type { Translate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import {
  progressNoteAge,
  progressNoteClock,
  type ProgressNoteAgeParams
} from '../../../shared/orchestration/progress-note-age'

/** A worker's progress note in the UI language, with its age unless it reads as current. */
export function localizedProgressNote(
  t: Translate,
  intlLocale: string,
  params: ProgressNoteAgeParams & { note: string }
): string {
  const at = progressNoteAge(params)
  if (at === null) {
    return params.note
  }
  if (at === 'unknown') {
    return t('orchestration.progressNote.earlier', '{{note}} (earlier note)', {
      note: params.note
    })
  }
  return t('orchestration.progressNote.aged', '{{note}} (note from {{clock}}, {{ago}})', {
    note: params.note,
    clock: progressNoteClock(at, params.now, intlLocale),
    ago: formatUiRelativeTime(at - params.now, intlLocale)
  })
}
