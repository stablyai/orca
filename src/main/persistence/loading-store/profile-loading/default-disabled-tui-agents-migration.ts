import { normalizeDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

type MigrationSettings = Partial<
  Pick<
    GlobalSettings,
    'disabledTuiAgents' | 'claudeAgentTeamsDefaultDisabledMigrated' | 'bobDefaultDisabledMigrated'
  >
>

// Why: existing profiles predate these opt-in agents, so seed each default once; for IBM Bob
// that also avoids exposing it to everyone who holds the unrelated `bob` binary.
export function migrateDefaultDisabledTuiAgents(settings: MigrationSettings | undefined): {
  disabledTuiAgents: GlobalSettings['disabledTuiAgents']
  needsSave: boolean
} {
  const disabledTuiAgents = normalizeDisabledTuiAgents(settings?.disabledTuiAgents)
  const seeds = [
    ['claude-agent-teams', settings?.claudeAgentTeamsDefaultDisabledMigrated === true],
    ['bob', settings?.bobDefaultDisabledMigrated === true]
  ] as const
  for (const [agent, migrated] of seeds) {
    if (!migrated && !disabledTuiAgents.includes(agent)) {
      disabledTuiAgents.push(agent)
    }
  }
  return { disabledTuiAgents, needsSave: seeds.some(([, migrated]) => !migrated) }
}
