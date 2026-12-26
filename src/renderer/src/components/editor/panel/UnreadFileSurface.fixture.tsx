import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EditorFileLoadErrorView } from '../loading/EditorFileLoadErrorView'
import { UnreadFileSurface } from './UnreadFileSurface'

const TEXT = 'first line\n  indented line typed before the restart\nlast line'

export const reading = defineFixture({
  width: 560,
  render: () => <UnreadFileSurface unsavedText={TEXT} />
})

export const failed = defineFixture({
  width: 560,
  render: () => (
    <UnreadFileSurface unsavedText={TEXT}>
      <EditorFileLoadErrorView
        message="Couldn't reach the remote host. Check the connection, then retry."
        onRetry={() => {}}
      />
    </UnreadFileSurface>
  )
})
