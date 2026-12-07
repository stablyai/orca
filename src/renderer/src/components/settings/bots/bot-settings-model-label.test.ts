import { expect, it } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import {
  explicitStructuredLaunchSeedOptions,
  structuredLaunchSeedOptions
} from '../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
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

it('names Settings > Agents launch defaults ahead of workspace catalog defaults and ignores remembered chat picks', () => {
  const rememberedOnly = { nativeChatSessionOptions: { codex: { model: 'gpt-6.2-astra' } } }
  const rememberedChat = structuredLaunchSeedOptions(rememberedOnly, 'codex')
  const rememberedBackground = explicitStructuredLaunchSeedOptions(rememberedOnly, 'codex')
  expect(botSettingsModelLabel('codex', catalog, rememberedChat?.model)?.label).toBe('GPT-6.2-Sol')
  expect(botSettingsModelLabel('codex', catalog, rememberedBackground?.model)?.label).toBe(
    'GPT-6.2-Sol'
  )

  const configured = {
    agentLaunchChoices: { codex: { model: 'gpt-6.2-astra' } },
    nativeChatSessionOptions: { codex: { model: 'gpt-6.2-sol' } }
  }
  const chat = structuredLaunchSeedOptions(configured, 'codex')
  const background = explicitStructuredLaunchSeedOptions(configured, 'codex')
  expect(botSettingsModelLabel('codex', catalog, chat?.model)).toMatchObject({
    id: 'gpt-6.2-astra',
    label: 'GPT-6.2-Astra'
  })
  expect(botSettingsModelLabel('codex', catalog, background?.model)).toMatchObject({
    id: 'gpt-6.2-astra',
    label: 'GPT-6.2-Astra'
  })
  expect(botSettingsModelLabel('codex', catalog, 'custom-model')?.label).toBe('custom-model')
  expect(
    botSettingsModelLabel('codex', { ...catalog, listingNamesConfiguredModel: false }, undefined)
  ).toBeUndefined()
})

it('keeps a late Settings reply only when it agrees with the observed menu model', () => {
  expect(botSettingsModelLabel('codex', catalog, undefined, 'gpt-6.2-sol')).toEqual({
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2-Sol'
  })
  expect(botSettingsModelLabel('codex', catalog, 'gpt-6.2-astra', 'gpt-6.2-sol')).toBeUndefined()
})
