import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DictationImportDialog } from './DictationImportDialog'

export const copiedFromWisprFlow = defineFixture({
  width: 820,
  render: () => (
    <DictationImportDialog
      open
      existing={[{ term: 'Orca' }]}
      initialText={
        'Dictionary\n\nOrca\n\ncooper netties → Kubernetes\n\n✨\nAcme Robotics, Inc.\n\nKubernetes'
      }
      onOpenChange={() => {}}
      onImport={() => true}
    />
  )
})
