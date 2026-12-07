import { defineFixture } from '../../../component-fixtures/component-fixture'
import { parsePluginDeclarativeTree } from '../../../../../shared/plugins/declarative/plugin-declarative-tree'
import { PluginDeclarativeView } from './PluginDeclarativeView'
import trees from './knowledge-panel-fixture.json'

function panel(scenario: keyof typeof trees) {
  const parsed = parsePluginDeclarativeTree(trees[scenario])
  if (!parsed.ok) {
    throw new Error('Seeded Knowledge panel tree failed validation')
  }
  return <PluginDeclarativeView tree={parsed.tree} onEvent={() => {}} />
}

export const browse = defineFixture({ width: 720, render: () => panel('configured folder') })
export const browseMobile = defineFixture({ width: 360, render: () => panel('configured folder') })
export const configure = defineFixture({ width: 720, render: () => panel('configure folder') })
export const empty = defineFixture({ width: 360, render: () => panel('folder not configured') })
