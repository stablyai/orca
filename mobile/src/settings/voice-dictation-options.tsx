import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { PickerModal } from '../components/sheets/PickerModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { DictationConfigChange, MobileSpeechSetup } from '../dictation/mobile-dictation-setup'
import { SettingsSection } from './settings-screen-frame'

const AUTO = 'auto'

/** The computer's dictation language, for models that take one. */
export function VoiceLanguageRow({
  setup,
  onPress
}: {
  setup: MobileSpeechSetup
  onPress: () => void
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (!setup.dictationLanguages) {
    return null
  }
  const current = setup.dictationLanguage ?? AUTO
  return (
    <ListRow
      title={t('settings.voiceSettingsScreen.language', 'Language')}
      value={
        current === AUTO
          ? t('settings.voiceSettingsScreen.languageAuto', 'Auto-detect')
          : (setup.dictationLanguages.find((option) => option.code === current)?.name ?? current)
      }
      picker
      testID="voice-language"
      onPress={onPress}
    />
  )
}

export function VoiceLanguagePicker({
  visible,
  setup,
  hostName,
  onSelect,
  onClose
}: {
  visible: boolean
  setup: MobileSpeechSetup | null
  hostName?: string
  onSelect: (language: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <PickerModal
      visible={visible}
      title={t('settings.voiceSettingsScreen.language', 'Language')}
      subtitle={hostName}
      searchable
      options={[
        { value: AUTO, label: t('settings.voiceSettingsScreen.languageAuto', 'Auto-detect') },
        ...(setup?.dictationLanguages ?? []).map(({ code, name }) => ({
          value: code,
          label: name,
          subtitle: code
        }))
      ]}
      selected={setup?.dictationLanguage ?? AUTO}
      onSelect={onSelect}
      onClose={onClose}
    />
  )
}

export function VoiceDeepgramSection({
  setup,
  onChange
}: {
  setup: MobileSpeechSetup
  onChange: (change: DictationConfigChange) => void
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (!setup.deepgram) {
    return null
  }
  const toggle = (
    title: string,
    subtitle: string,
    value: boolean,
    change: (next: boolean) => DictationConfigChange
  ): React.JSX.Element => (
    <ListRow
      title={title}
      subtitle={subtitle}
      accessory={
        <MobileSwitch
          accessibilityLabel={title}
          value={value}
          onValueChange={(next) => onChange(change(next))}
        />
      }
    />
  )
  return (
    <SettingsSection title={t('settings.voiceSettingsScreen.deepgramSection', 'Deepgram')}>
      {toggle(
        t('settings.voiceSettingsScreen.deepgramSmartFormat', 'Smart formatting'),
        t(
          'settings.voiceSettingsScreen.deepgramSmartFormatDescription',
          'Writes numbers and dates as digits.'
        ),
        setup.deepgram.smartFormat,
        (deepgramSmartFormat) => ({ deepgramSmartFormat })
      )}
      {toggle(
        t('settings.voiceSettingsScreen.deepgramProfanityFilter', 'Filter profanity'),
        t(
          'settings.voiceSettingsScreen.deepgramProfanityFilterDescription',
          'Replaces swear words with asterisks.'
        ),
        setup.deepgram.profanityFilter,
        (deepgramProfanityFilter) => ({ deepgramProfanityFilter })
      )}
      {toggle(
        t('settings.voiceSettingsScreen.removeFillerWords', 'Remove filler words'),
        t(
          'settings.voiceSettingsScreen.removeFillerWordsDescription',
          'Off keeps “um” and “uh” with an English language.'
        ),
        setup.removeFillerWords !== false,
        (removeFillerWords) => ({ removeFillerWords })
      )}
    </SettingsSection>
  )
}
