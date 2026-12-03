import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookRowsSource } from './agent-hook-rows-sources'
import { AgentHookRowList } from './AgentHookConsentRows'

function status(
  agent: AgentHookTarget,
  managedHooksPresent: boolean,
  configPath: string
): AgentHookInstallStatus {
  return {
    agent,
    state: managedHooksPresent ? 'installed' : 'not_installed',
    configPath,
    managedHooksPresent,
    detail: null
  }
}

const source: AgentHookRowsSource = {
  agents: ['claude', 'codex', 'cursor', 'grok'],
  onDisk: ['claude', 'codex', 'cursor'],
  isWslRemovalUnavailable: (agent) => agent === 'cursor',
  consent: { grok: 'granted' },
  statuses: [
    status('claude', true, '~/.claude/settings.json'),
    status('codex', false, '~/.codex/hooks.json'),
    status('cursor', true, ''),
    status('grok', false, '')
  ],
  refresh: () => {},
  decide: async () => null
}

// The fixture frame pads 16 px a side; a host's card adds 20 px padding and a border a side.
const rows = (listWidth: number, host = false) =>
  defineFixture({
    width: listWidth + 32 + (host ? 42 : 0),
    render: () => (
      <AgentHookRowList
        source={source}
        title={host ? 'Agent status hooks on Build box' : undefined}
        description={
          host ? 'Install and Remove change the agent settings on Build box.' : undefined
        }
      />
    )
  })

// 130 and 210 are the Settings pane's list widths at 520 and 600 px windows.
export const window520 = rows(130)
export const window600 = rows(210)
export const belowBreakpoint = rows(340)
export const wide = rows(688)
export const hostWindow520 = rows(160, true)
export const hostWide = rows(688, true)
