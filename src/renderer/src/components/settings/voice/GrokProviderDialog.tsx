import { useTranslate } from '@/i18n/use-translate'
import {
  GROK_SPEECH_BASE_URL,
  GROK_SPEECH_MODEL,
  isSameGrokSpeechEndpoint
} from '../../../../../shared/speech/grok-speech-endpoint'
import {
  SpeechProviderDialog,
  type SpeechProviderDialogProps,
  type SpeechProviderForm
} from './SpeechProviderDialog'

const form: SpeechProviderForm = {
  id: 'grok-speech',
  defaultBaseUrl: GROK_SPEECH_BASE_URL,
  defaultModel: GROK_SPEECH_MODEL,
  keyRequired: true,
  load: () => window.api.speech.getGrokProvider(),
  save: (provider) => window.api.speech.saveGrokProvider(provider),
  isSameEndpoint: isSameGrokSpeechEndpoint
}

export function GrokProviderDialog(props: SpeechProviderDialogProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SpeechProviderDialog
      {...props}
      form={form}
      title={t('components.settings.voice.grok.title', 'Grok transcription')}
      description={t(
        'components.settings.voice.grok.description',
        'Audio is sent to xAI only when the Grok model is selected.'
      )}
      baseUrlPlaceholder={GROK_SPEECH_BASE_URL}
      modelPlaceholder={GROK_SPEECH_MODEL}
      keyPlaceholder={t('components.settings.voice.grok.keyPlaceholder', 'xAI API key')}
    />
  )
}
