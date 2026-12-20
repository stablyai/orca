import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCommitMessageAgentCapability } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import type { CommitMessageAiModelCapability } from '../../../../../shared/source-control/ai/generation/commit-message-ai-types'
import { getDefaultSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { getTextGenerationModels } from '../../../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import {
  EMPTY_COMMIT_MESSAGE_AI_SETTINGS,
  resolveCommitMessageSelectedModel
} from './commit-message-settings-selection'

const NOW = Date.UTC(2026, 10, 25, 12)

const ACCOUNT_LISTING_WITH_DEFAULT: CommitMessageAiModelCapability[] = [
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', isDefault: true }
]

const ACCOUNT_LISTING_WITHOUT_DEFAULT: CommitMessageAiModelCapability[] =
  ACCOUNT_LISTING_WITH_DEFAULT.map(({ isDefault: _isDefault, ...model }) => model)

function codexCapabilityForListing(listing: CommitMessageAiModelCapability[]) {
  const base = getCommitMessageAgentCapability('codex')!
  return {
    ...base,
    models: getTextGenerationModels(
      base.models,
      {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'codex',
        discoveredModelsByAgentByHost: { local: { codex: listing } },
        discoveredAtByAgentByHost: { local: { codex: NOW } }
      },
      undefined,
      'local',
      'codex'
    )
  }
}

describe('resolveCommitMessageSelectedModel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('excludes Config default from implicit fallback while preserving explicit selection', () => {
    const withDefault = codexCapabilityForListing(ACCOUNT_LISTING_WITH_DEFAULT)
    expect(withDefault.models.map((m) => m.id)).toEqual(['default', 'gpt-6.1-terra', 'gpt-6-luna'])
    expect(
      resolveCommitMessageSelectedModel(EMPTY_COMMIT_MESSAGE_AI_SETTINGS, withDefault).id
    ).toBe('gpt-6-luna')
    expect(
      resolveCommitMessageSelectedModel(
        { ...EMPTY_COMMIT_MESSAGE_AI_SETTINGS, selectedModelByAgent: { codex: 'gpt-5.5' } },
        withDefault
      ).id
    ).toBe('gpt-6-luna')

    // Listing without gpt-5.6-terra and without an isDefault marker falls back to the first concrete model, not 'default'.
    const withoutDefault = codexCapabilityForListing(ACCOUNT_LISTING_WITHOUT_DEFAULT)
    expect(
      resolveCommitMessageSelectedModel(EMPTY_COMMIT_MESSAGE_AI_SETTINGS, withoutDefault).id
    ).toBe('gpt-6.1-terra')

    // Explicit user selection of Config default still resolves to 'default'.
    expect(
      resolveCommitMessageSelectedModel(
        { ...EMPTY_COMMIT_MESSAGE_AI_SETTINGS, selectedModelByAgent: { codex: 'default' } },
        withoutDefault
      ).id
    ).toBe('default')
  })
})
