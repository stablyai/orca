import { describe, expect, it } from 'vitest'
import { migrateDefaultDisabledTuiAgents } from './default-disabled-tui-agents-migration'

describe('migrateDefaultDisabledTuiAgents', () => {
  it('seeds each opt-in agent once and never re-disables one the user enabled', () => {
    expect(migrateDefaultDisabledTuiAgents({ disabledTuiAgents: ['codex'] })).toEqual({
      disabledTuiAgents: ['codex', 'claude-agent-teams', 'bob'],
      needsSave: true
    })
    expect(
      migrateDefaultDisabledTuiAgents({
        disabledTuiAgents: ['claude-agent-teams'],
        claudeAgentTeamsDefaultDisabledMigrated: true
      })
    ).toEqual({ disabledTuiAgents: ['claude-agent-teams', 'bob'], needsSave: true })
    expect(
      migrateDefaultDisabledTuiAgents({
        disabledTuiAgents: [],
        claudeAgentTeamsDefaultDisabledMigrated: true,
        bobDefaultDisabledMigrated: true
      })
    ).toEqual({ disabledTuiAgents: [], needsSave: false })
  })
})
