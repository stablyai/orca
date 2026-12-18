import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

const entry: AgentPickerEntry = {
  agent: 'hermes',
  label: 'Hermes',
  rows: [{ kind: 'cli', agent: 'hermes' }],
  surfaces: ['terminal'],
  defaultSurface: 'terminal',
  terminal: {},
  structured: {},
  catalog: { origin: 'unknown' },
  draftTarget: { key: 'local', executionHostId: 'local' }
}

function HermesProfileSetup(): React.JSX.Element {
  const [draft, setDraft] = useState<AgentPickerDraft>({
    agent: 'hermes',
    surface: 'terminal',
    choices: { options: { profile: 'work' } }
  })
  return (
    <AgentLaunchSetupPanel
      entry={entry}
      draft={draft}
      getDraft={() => draft}
      onDraftChange={(next) => setDraft(next)}
      onUse={() => {}}
    />
  )
}

export const hermesProfile = defineFixture({
  width: 420,
  render: () => <HermesProfileSetup />
})
