import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeBot } from '../../automations/automations-page-fixtures'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { McpServerWorkspacesGroup } from './McpServerWorkspacesGroup'

const server = {
  id: 'linear-0000000001',
  name: 'linear',
  detail: 'https://mcp.linear.app/mcp',
  transport: 'http' as const,
  remote: false,
  agentsOff: [],
  workspaces: { later: true, on: [], off: [] },
  sharedProcess: false
}

const workspaces = [
  { key: 'repo:orca', name: 'orca', kind: 'repo' as const },
  { key: 'folder:atlas', name: 'Atlas', kind: 'folder' as const },
  { key: 'folder:fw-ops', name: 'Atlas', kind: 'folder' as const }
]

const renderGroup = () => (
  <div className="settings-view-shell bg-background p-6">
    <McpServerWorkspacesGroup target={{ kind: 'local' }} server={server} workspaces={workspaces} />
  </div>
)

/** Workspaces group with bots enabled: notes that each bot also needs its own switch on. */
export const botsEnabled = defineFixture({
  width: 720,
  store: { settings: { ...getDefaultSettings('/home/fixture'), botsEnabled: true } },
  setup: () => stubBots([makeBot({ name: 'Atlas' })]),
  render: renderGroup
})

/** Workspaces group with bots disabled: shows only the workspace summary. */
export const botsDisabled = defineFixture({
  width: 720,
  store: { settings: { ...getDefaultSettings('/home/fixture'), botsEnabled: false } },
  setup: () => stubBots([makeBot({ name: 'Atlas' })]),
  render: renderGroup
})
