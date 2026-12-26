import { expect, it } from 'vitest'
import { migrateAgentPermissionChoice } from './tui-agent-permission-lift'

it('keeps the saved permission of an agent this version does not know', () => {
  const overrides: Record<string, unknown> = {
    empryo: 'own',
    'agent-from-a-newer-orca': 'own',
    codex: 'not-a-choice'
  }
  const loaded = migrateAgentPermissionChoice({
    agentLaunchChoices: {},
    agentPermissionDefault: 'full-access',
    agentPermissionOverrides: overrides
  })
  expect(loaded.agentPermissionOverrides).toEqual({
    empryo: 'own',
    'agent-from-a-newer-orca': 'own'
  })
})
