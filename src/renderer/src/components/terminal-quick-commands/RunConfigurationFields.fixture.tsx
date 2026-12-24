import { defineFixture } from '../../component-fixtures/component-fixture'
import { RunConfigurationFields } from './RunConfigurationFields'

export const nodeScript = defineFixture({
  width: 620,
  render: () => (
    <RunConfigurationFields
      config={{ runtime: 'node', program: 'src/demo file.js', args: '--name "Hello world"' }}
      onChange={() => {}}
    />
  )
})
