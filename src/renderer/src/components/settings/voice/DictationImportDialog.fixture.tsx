import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DictationImportDialog } from './DictationImportDialog'

export const wisprCsvPreview = defineFixture({
  width: 820,
  render: () => (
    <DictationImportDialog
      open
      existing={[{ term: 'Orca' }]}
      initialText={'Orca\n"Whisper Flow","Wispr Flow"\nOpenAI; Expo\nOpenAI'}
      onOpenChange={() => {}}
      onImport={() => true}
    />
  )
})
