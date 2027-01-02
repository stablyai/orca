import { defineFixture } from '../../../component-fixtures/component-fixture'
import { parsePluginDeclarativeTree } from '../../../../../shared/plugins/declarative/plugin-declarative-tree'
import { PluginDeclarativeView } from './PluginDeclarativeView'

function preview(raw: unknown): React.JSX.Element {
  const parsed = parsePluginDeclarativeTree(raw)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return <PluginDeclarativeView tree={parsed.tree} onEvent={() => {}} />
}

export const treeLimit = defineFixture({
  width: 320,
  render: () =>
    preview({
      type: 'Tree',
      props: {
        label: 'Notes',
        items: Array.from({ length: 2001 }, (_, index) => ({
          key: `note-${index}`,
          label: `Note ${index}`
        }))
      }
    })
})

export const tableLimit = defineFixture({
  width: 320,
  render: () =>
    preview({
      type: 'Table',
      props: {
        label: 'Notes',
        columns: Array.from({ length: 33 }, (_, index) => ({
          key: `column-${index}`,
          label: `Column ${index}`
        })),
        rows: []
      }
    })
})

export const missingLabel = defineFixture({
  width: 320,
  render: () => preview({ type: 'Tree', props: { items: [] } })
})

export const unknown = defineFixture({
  width: 320,
  render: () => preview({ type: 'FutureWidget' })
})
