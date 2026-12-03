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

const rows = (width: number) =>
  defineFixture({ width, render: () => <AgentHookRowList source={source} /> })

// 130 and 210 are the Settings pane's content widths at 520 and 600 px windows.
export const window520 = rows(130)
export const window600 = rows(210)
export const medium = rows(360)
export const wide = rows(720)
