import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { RuntimeProjectAccess } from '../../../../../../shared/remote-runtime/pairing/runtime-project-access'
import { RuntimeProjectAccessPicker } from './RuntimeProjectAccessPicker'
import { SAMPLE_PROJECTS } from './runtime-project-access-samples'

function Picker({ initial }: { initial: RuntimeProjectAccess }): React.JSX.Element {
  const [value, setValue] = useState(initial)
  return (
    <RuntimeProjectAccessPicker
      idPrefix="fixture-projects"
      projects={SAMPLE_PROJECTS}
      value={value}
      onChange={setValue}
    />
  )
}

// "Share this computer" body width, as RuntimeAccessGrantList.fixture.tsx.
const WIDTH = 528

export const fullAccess = defineFixture({
  width: WIDTH,
  render: () => <Picker initial={{ kind: 'all' }} />
})

export const selectedProjects = defineFixture({
  width: WIDTH,
  render: () => <Picker initial={{ kind: 'projects', repoIds: ['web-app', 'api-server'] }} />
})

export const selectedHiddenProject = defineFixture({
  width: WIDTH,
  render: () => <Picker initial={{ kind: 'projects', repoIds: ['web-app', 'legacy-site'] }} />
})
