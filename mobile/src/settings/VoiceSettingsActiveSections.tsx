import type { DictationTerm } from '../../../src/shared/speech/dictation/dictation-dictionary'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileDictationVocabularySection } from './MobileDictationVocabularySection'
import { SettingsNote, SettingsSection } from './settings-screen-frame'

export function VoiceSettingsActiveSections({
  mode,
  model,
  error,
  terms,
  onMode,
  onModel,
  onImport
}: {
  mode: string | undefined
  model: string
  error: string | null
  terms: readonly DictationTerm[]
  onMode: () => void
  onModel: () => void
  onImport: (terms: DictationTerm[]) => Promise<void>
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <>
      <SettingsSection footer={error ? <SettingsNote error>{error}</SettingsNote> : undefined}>
        <ListRow
          key="mode"
          title={t('settings.voiceSettingsScreen.mode', 'Mode')}
          value={mode}
          picker
          testID="voice-mode"
          onPress={onMode}
        />
        <ListRow
          key="model"
          title={t('settings.voiceSettingsScreen.model', 'Model')}
          value={model}
          picker
          testID="voice-model-picker"
          onPress={onModel}
        />
      </SettingsSection>
      <MobileDictationVocabularySection terms={terms} onImport={onImport} />
    </>
  )
}
