import {
  MAX_DICTATION_TERMS,
  type DictationTerm
} from '#shared/speech/dictation/dictation-dictionary'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'

let lastSave: Promise<unknown> = Promise.resolve()

/**
 * Applies `edit` to the personal vocabulary once earlier edits have settled, so none overwrites another;
 * false when they no longer fit the limit or Orca didn't accept the settings update.
 */
export function savePersonalDictationTerms(
  edit: (current: readonly DictationTerm[]) => DictationTerm[]
): Promise<boolean> {
  const save = lastSave.then(() => writeEditedTerms(edit))
  lastSave = save
  return save
}

async function writeEditedTerms(
  edit: (current: readonly DictationTerm[]) => DictationTerm[]
): Promise<boolean> {
  const { settings, updateSettingsOrThrow } = useAppStore.getState()
  const voice = settings?.voice ?? getDefaultVoiceSettings()
  const current = voice.dictationTerms ?? []
  const dictationTerms = edit(current)
  // An earlier queued edit can take the places this one counted on; dictation ignores what is over the limit.
  if (dictationTerms.length > Math.max(MAX_DICTATION_TERMS, current.length)) {
    return false
  }
  try {
    await updateSettingsOrThrow({ voice: { ...voice, dictationTerms } })
    return true
  } catch (error) {
    console.error('Failed to save dictation terms:', error)
    return false
  }
}
