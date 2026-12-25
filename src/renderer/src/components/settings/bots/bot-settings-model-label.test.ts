import { expect, it } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import { botSettingsModelLabel } from './bot-settings-model-label'

const catalog = {
  origin: 'probe',
  fetchedAt: 1,
  listingNamesConfiguredModel: true,
  models: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', isDefault: true, efforts: [] },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', isDefault: false, efforts: [] }
  ]
} satisfies AgentSessionModelCatalogResult

it('names an unlisted saved Claude default like the launch pickers', () => {
  expect(botSettingsModelLabel('claude', undefined, 'claude-opus-5-5')).toEqual({
    id: 'claude-opus-5-5',
    label: 'Opus 5.5'
  })
  expect(botSettingsModelLabel('codex', undefined, 'claude-opus-5-5')).toEqual({
    id: 'claude-opus-5-5',
    label: 'claude-opus-5-5'
  })
})

it('keeps a late Settings reply only when it agrees with the observed menu model', () => {
  expect(botSettingsModelLabel('codex', catalog, undefined, 'gpt-6.2-sol')).toEqual({
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2-Sol'
  })
  expect(botSettingsModelLabel('codex', catalog, 'gpt-6.2-astra', 'gpt-6.2-sol')).toBeUndefined()
})
