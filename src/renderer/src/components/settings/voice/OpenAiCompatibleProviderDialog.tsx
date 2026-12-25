import { useTranslate } from '@/i18n/use-translate'
import { isSameOpenAiCompatibleEndpoint } from '../../../../../shared/speech/openai-compatible-endpoint'
import {
  SpeechProviderDialog,
  type SpeechProviderDialogProps,
  type SpeechProviderForm
} from './SpeechProviderDialog'

const form: SpeechProviderForm = {
  id: 'openai-compatible',
  defaultBaseUrl: '',
  defaultModel: '',
  keyRequired: false,
  load: () => window.api.speech.getOpenAiCompatibleProvider(),
  save: (provider) => window.api.speech.saveOpenAiCompatibleProvider(provider),
  isSameEndpoint: isSameOpenAiCompatibleEndpoint
}

export function OpenAiCompatibleProviderDialog(
  props: SpeechProviderDialogProps
): React.JSX.Element {
  const t = useTranslate()
  return (
    <SpeechProviderDialog
      {...props}
      form={form}
      title={t('components.settings.voice.openAiCompatible.title', 'OpenAI-compatible provider')}
      description={t(
        'components.settings.voice.openAiCompatible.description',
        'Audio goes here only when you select the OpenAI-compatible model. Supports Groq, Mistral, OpenAI and local servers.'
      )}
      baseUrlPlaceholder={t(
        'components.settings.voice.openAiCompatible.baseUrlPlaceholder',
        'https://api.groq.com/openai/v1'
      )}
      modelPlaceholder={t(
        'components.settings.voice.openAiCompatible.modelPlaceholder',
        'whisper-large-v3-turbo'
      )}
      keyPlaceholder={t(
        'components.settings.voice.openAiCompatible.keyOptional',
        'Optional for local servers'
      )}
    />
  )
}
