// @protected-copy
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

const LISTED_FILES_IN_LINE = 3

export function moreUnsavedFilesLabel(count: number, t: Translate = translate): string {
  return t('components.workspace.delete.unsavedEdits.moreFiles', 'and {{value}} more', {
    value: count
  })
}

export function listUnsavedFileNames(names: readonly string[], t: Translate = translate): string {
  const listed = names.slice(0, LISTED_FILES_IN_LINE).join(', ')
  const hidden = names.length - LISTED_FILES_IN_LINE
  return hidden > 0 ? `${listed} ${moreUnsavedFilesLabel(hidden, t)}` : listed
}
