import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import {
  DICTATION_LANGUAGE_AUTO,
  DICTATION_LANGUAGE_TRADITIONAL_CHINESE,
  DICTATION_LANGUAGES,
  engineDictationLanguage
} from '../../../../../shared/speech/models/dictation-language'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { languageDisplayName, uiCollator } from '@/i18n/ui-intl-formatters'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { speechModelLabel } from './speech-model-label'
import { expectedSpeechLanguage } from '#shared/speech/models/speech-model-quality'
import { VOICE_SETTING_ANCHORS } from './voice-pane-search'

// Intl formatter caches key on option identity, so this must be a module constant.
const NAME_COLLATOR: Intl.CollatorOptions = { sensitivity: 'base' }

function describeLanguageSetting(
  model: SpeechModelManifest | undefined,
  language: string,
  modelIgnoresLanguage: boolean,
  t: Translate = translate,
  intlLocale?: string
): string {
  if (model && modelIgnoresLanguage) {
    const label = speechModelLabel(model, t)
    // Models without a language hint either know one language or work out which of theirs you speak.
    return model.languages.length === 1
      ? t(
          'components.settings.voice.dictationLanguage.alwaysUses',
          'The language you speak. {{model}} always uses {{language}}.',
          { model: label, language: languageDisplayName(model.languages[0], intlLocale) }
        )
      : t(
          'components.settings.voice.dictationLanguage.detectsItself',
          'The language you speak. {{model}} detects it by itself.',
          { model: label }
        )
  }
  if (
    model?.languageSpecific &&
    language !== DICTATION_LANGUAGE_AUTO &&
    !engineDictationLanguage(model, language)
  ) {
    return t(
      'components.settings.voice.dictationLanguage.tinyAsrUnsupported',
      'This {{model}} model does not support {{language}} and will use {{fallback}}. Choose a model that supports your language.',
      {
        model: speechModelLabel(model, t),
        language: languageDisplayName(language, intlLocale),
        fallback: languageDisplayName(expectedSpeechLanguage(model, language), intlLocale)
      }
    )
  }
  if (model?.languageSpecific && !engineDictationLanguage(model, language)) {
    return t(
      'components.settings.voice.dictationLanguage.cannotDetect',
      "Choose the language you speak. {{model}} can't detect it.",
      { model: speechModelLabel(model, t) }
    )
  }
  if (model && language !== DICTATION_LANGUAGE_AUTO && !engineDictationLanguage(model, language)) {
    return t(
      'components.settings.voice.dictationLanguage.unsupported',
      "{{model}} doesn't support {{language}}, so it detects the language itself.",
      { model: speechModelLabel(model, t), language: languageDisplayName(language, intlLocale) }
    )
  }
  return t(
    'components.settings.voice.dictationLanguage.rated',
    'The language you speak. Quality is rated for it.'
  )
}

type VoiceDictationLanguageSettingProps = {
  voiceSettings: VoiceSettings
  selectedModel: SpeechModelManifest | undefined
  catalog: readonly SpeechModelManifest[]
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
  className?: string
}

export function VoiceDictationLanguageSetting({
  voiceSettings,
  selectedModel,
  catalog,
  onUpdateVoiceSettings,
  className
}: VoiceDictationLanguageSettingProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const modelIgnoresLanguage = selectedModel !== undefined && !selectedModel.dictationLanguages
  const language = voiceSettings.dictationLanguage || DICTATION_LANGUAGE_AUTO
  // Every language, even ones this model lacks: the choice also rates the other models.
  const codes = [
    ...new Set([
      ...(language === DICTATION_LANGUAGE_AUTO ? [] : [language]),
      ...DICTATION_LANGUAGES,
      DICTATION_LANGUAGE_TRADITIONAL_CHINESE,
      ...(selectedModel?.dictationLanguages ?? []),
      // These models are listed only once their language is chosen, so it must be on offer first.
      ...catalog.flatMap((model) => (model.languageSpecific ? model.languages : []))
    ])
  ]
  const collator = uiCollator(NAME_COLLATOR, intlLocale)
  const options = codes
    .map((code) => ({ code, name: languageDisplayName(code, intlLocale) }))
    .sort((a, b) => collator.compare(a.name, b.name))
  const label = t('components.settings.voice.language.title', 'Language')
  const autoLabel = t('components.settings.voice.dictationLanguage.auto', 'Auto-detect')

  return (
    <SettingsRow
      id={VOICE_SETTING_ANCHORS.language}
      className={className}
      label={label}
      description={describeLanguageSetting(
        selectedModel,
        language,
        modelIgnoresLanguage,
        t,
        intlLocale
      )}
      control={
        <SettingsSearchableSelect
          ariaLabel={label}
          fitValue
          value={language}
          groups={[
            {
              key: 'dictation-languages',
              options: [
                { value: DICTATION_LANGUAGE_AUTO, label: autoLabel },
                ...options.map(({ code, name }) => ({
                  value: code,
                  label: name,
                  keywords: [code]
                }))
              ]
            }
          ]}
          searchPlaceholder={t(
            'auto.components.settings.SettingsSearchableSelect.searchLanguages',
            'Search languages…'
          )}
          onValueChange={(value) => onUpdateVoiceSettings({ dictationLanguage: value })}
        />
      }
    />
  )
}
