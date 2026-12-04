import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EditorFileLoadErrorView } from './EditorFileLoadErrorView'

/** A notebook past the notebook size limit, as the main process refuses it. */
export const notebookTooLarge = defineFixture({
  width: 720,
  render: () => (
    <div className="h-[260px]">
      <EditorFileLoadErrorView
        message="Error invoking remote method 'fs:readFile': Error: Notebook too large to open: 141.3MB exceeds 128MB limit"
        onRetry={() => {}}
      />
    </div>
  )
})
