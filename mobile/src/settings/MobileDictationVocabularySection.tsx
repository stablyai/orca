import { useState } from 'react'
import type { DictationTerm } from '../../../src/shared/speech/dictation/dictation-dictionary'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileDictationImportDrawer } from './MobileDictationImportDrawer'
import { SettingsSection } from './settings-screen-frame'

export function MobileDictationVocabularySection({
  terms,
  onImport
}: {
  terms: readonly DictationTerm[]
  onImport: (terms: DictationTerm[]) => Promise<void>
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [importOpen, setImportOpen] = useState(false)
  return (
    <>
      <SettingsSection title={t('settings.voiceSettingsScreen.vocabulary', 'Vocabulary')}>
        <ListRow
          title={t('settings.voiceSettingsScreen.importWords', 'Import word list')}
          value={String(terms.length)}
          picker
          onPress={() => setImportOpen(true)}
        />
      </SettingsSection>
      <MobileDictationImportDrawer
        visible={importOpen}
        existing={terms}
        onClose={() => setImportOpen(false)}
        onImport={onImport}
      />
    </>
  )
}
