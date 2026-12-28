import { expect, it } from 'vitest'
import { agentLaunchSettingsMutationUpdates } from '../choices/agent-launch-settings'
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

it('keeps a seeded permission for an agent this host does not know, and never reseeds', () => {
  const seed = {
    type: 'seed-permission',
    choice: 'full-access',
    overrides: { codex: 'ask', 'agent-from-a-newer-orca': 'own' }
  } as const
  const untouched = { agentPermissionDefault: 'full-access', agentPermissionOverrides: {} } as const
  const seeded = agentLaunchSettingsMutationUpdates(untouched, seed, 'linux')
  expect(seeded).toEqual({
    agentPermissionDefault: 'full-access',
    agentPermissionOverrides: { codex: 'ask', 'agent-from-a-newer-orca': 'own' }
  })
  const chosenOnHost = { ...seeded, agentPermissionOverrides: { codex: 'own' } } as const
  expect(agentLaunchSettingsMutationUpdates(chosenOnHost, seed, 'linux')).toEqual({})
})
