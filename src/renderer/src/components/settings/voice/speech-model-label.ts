import type { SpeechModelManifest } from '../../../../../shared/speech/speech-types'
import type { Translate } from '@/i18n/use-translate'

export function speechModelLabel(
  model: Pick<SpeechModelManifest, 'id' | 'label'>,
  t: Translate
): string {
  if (model.id === 'openai-compatible') {
    return t('components.settings.voice.models.openAiCompatibleLabel', 'OpenAI-compatible')
  }
  return model.label
}
