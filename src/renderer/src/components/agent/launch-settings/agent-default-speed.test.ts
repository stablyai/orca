import { expect, it } from 'vitest'
import { withoutUnofferedSpeed } from './agent-default-speed'
import { agentLaunchSettingsMutationUpdates } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { AgentModelOptionChoices } from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'

const listing: AgentSessionModelCatalogResult = {
  origin: 'probe',
  fetchedAt: 1,
  models: [
    { id: 'claude-opus-5-5', label: 'Opus', isDefault: true, efforts: [], supportsFastMode: true },
    {
      id: 'claude-haiku-5-5',
      label: 'Haiku',
      isDefault: false,
      efforts: [],
      supportsFastMode: false
    },
    {
      id: 'gpt-6.2-sol',
      label: 'Sol',
      isDefault: false,
      efforts: [],
      serviceTiers: [{ value: 'priority', label: 'Fast' }]
    }
  ]
}
const FAST = { effort: 'high', fastMode: 'true' }

type ModelPick = {
  name: string
  agent: 'claude' | 'codex'
  saved: AgentModelOptionChoices
  model: string | null
  kept: AgentModelOptionChoices
}

// Fast costs more. Saved with no model behind it, it also reaches a worker started on any other one.
it.each<ModelPick>([
  {
    name: 'leaving Opus for the agent default drops Fast and keeps the effort',
    agent: 'claude',
    saved: { model: 'claude-opus-5-5', options: FAST },
    model: null,
    kept: { options: { effort: 'high' } }
  },
  {
    name: 'leaving a Codex model for the agent default drops its tier',
    agent: 'codex',
    saved: { model: 'gpt-6.2-sol', options: { serviceTier: 'priority' } },
    model: null,
    kept: {}
  },
  {
    name: 'a modelless Fast does not follow to a model without it',
    agent: 'claude',
    saved: { options: FAST },
    model: 'claude-haiku-5-5',
    kept: { model: 'claude-haiku-5-5', options: { effort: 'high' } }
  },
  {
    name: 'a modelless Fast stays on a model that offers it',
    agent: 'claude',
    saved: { options: FAST },
    model: 'claude-opus-5-5',
    kept: { model: 'claude-opus-5-5', options: FAST }
  }
])('$name', ({ agent, saved, model, kept }) => {
  const patch = withoutUnofferedSpeed({ agent, listing, saved }, { model })
  const updates = agentLaunchSettingsMutationUpdates(
    { agentPermissionDefault: 'own', agentLaunchChoices: { [agent]: saved } },
    { type: 'launch-choices', agent, patch },
    'linux'
  )
  expect(updates.agentLaunchChoices?.[agent] ?? {}).toEqual(kept)
})

it('picking the saved model again keeps its tier while the model list is missing', () => {
  const model = 'gpt-6.2-sol'
  const saved = { model, options: { serviceTier: 'priority' } }
  expect(withoutUnofferedSpeed({ agent: 'codex', listing: undefined, saved }, { model })).toEqual({
    model
  })
})
