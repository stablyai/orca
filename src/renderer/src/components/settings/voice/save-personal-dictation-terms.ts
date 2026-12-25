import type { DictationTerm } from '../../../../../shared/speech/dictation/dictation-dictionary'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'

/** Saves the personal vocabulary; false when the settings write failed. */
export async function savePersonalDictationTerms(
  dictationTerms: DictationTerm[]
): Promise<boolean> {
  const { settings, updateSettingsOrThrow } = useAppStore.getState()
  try {
    await updateSettingsOrThrow({
      voice: { ...(settings?.voice ?? getDefaultVoiceSettings()), dictationTerms }
    })
    return true
  } catch (error) {
    console.error('Failed to save dictation terms:', error)
    return false
  }
}
