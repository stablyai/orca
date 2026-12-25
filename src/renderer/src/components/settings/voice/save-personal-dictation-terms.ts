import type { DictationTerm } from '../../../../../shared/speech/dictation/dictation-dictionary'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'

let lastSave: Promise<unknown> = Promise.resolve()

/**
 * Applies `edit` to the personal vocabulary once earlier edits have settled, so none overwrites another;
 * false when Orca didn't accept the settings update.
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
  try {
    await updateSettingsOrThrow({
      voice: { ...voice, dictationTerms: edit(voice.dictationTerms ?? []) }
    })
    return true
  } catch (error) {
    console.error('Failed to save dictation terms:', error)
    return false
  }
}
