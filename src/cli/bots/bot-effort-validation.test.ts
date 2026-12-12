import { describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import {
  formatBotFallbackEntry,
  normalizeBotFallbackAgents,
  parseBotFallbackSpec
} from '../../shared/bots/bot-fallback'
import { computeBotLaunchUpdate, validateBotModelEffort } from './bot-effort-validation'

function makeBot(overrides: Record<string, unknown> = {}): Bot {
  return BotSchema.parse({
    id: 'bot-1',
    name: 'Dev Expensive',
    hostId: 'local',
    folder: 'dev-expensive',
    folderWorkspaceId: 'folder:dev-expensive',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
}

describe('fallback spec parsing and formatting with @effort', () => {
  it('parses <agent>:<model>@<effort>, <agent>@<effort>, and <agent>:<model>', () => {
    expect(parseBotFallbackSpec('antigravity:gemini-4-carbon@medium')).toEqual({
      agent: 'antigravity',
      model: 'gemini-4-carbon',
      effort: 'medium'
    })
    expect(parseBotFallbackSpec('claude@high')).toEqual({
      agent: 'claude',
      effort: 'high'
    })
    expect(parseBotFallbackSpec('omp:zai/glm-5.4')).toEqual({
      agent: 'omp',
      model: 'zai/glm-5.4'
    })
    expect(() => parseBotFallbackSpec('antigravity:gemini-4-carbon@')).toThrow(/Missing effort/)
    expect(() => parseBotFallbackSpec('claude@')).toThrow(/Missing effort/)
    expect(() => parseBotFallbackSpec('omp:@high')).toThrow(/Missing model/)
  })

  it('preserves effort through normalizeBotFallbackAgents and formatBotFallbackEntry', () => {
    const normalized = normalizeBotFallbackAgents(
      [
        { agent: 'antigravity', model: ' gemini-4-carbon ', effort: ' medium ' },
        { agent: 'omp', model: 'zai/glm-5.4' },
        { agent: 'claude', effort: 'high' }
      ],
      'claude'
    )
    expect(normalized).toEqual([
      { agent: 'antigravity', model: 'gemini-4-carbon', effort: 'medium' },
      { agent: 'omp', model: 'zai/glm-5.4' }
    ])
    expect(formatBotFallbackEntry(normalized[0])).toBe('antigravity (gemini-4-carbon@medium)')
    expect(formatBotFallbackEntry(normalized[1])).toBe('omp (zai/glm-5.4)')
    expect(formatBotFallbackEntry({ agent: 'claude', effort: 'high' })).toBe('claude (@high)')
  })
})

describe('computeBotLaunchUpdate', () => {
  it('computes agent+model+effort, effort-only, model change reset, --clear-effort, and fallback-only', () => {
    const baseBot = makeBot({
      agent: 'claude',
      launch: { model: 'claude-sonnet-5-5', options: { effort: 'high', fastMode: 'true' } }
    })

    const initial = computeBotLaunchUpdate(makeBot(), {
      agent: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'high'
    })
    expect(initial).toMatchObject({
      targetAgent: 'claude',
      targetModel: 'claude-sonnet-5-5',
      targetEffort: 'high',
      hasLaunchMutation: true,
      launchUpdate: { model: 'claude-sonnet-5-5', options: { effort: 'high' } }
    })

    const effortOnly = computeBotLaunchUpdate(baseBot, { effort: 'max' })
    expect(effortOnly).toMatchObject({
      targetAgent: 'claude',
      targetModel: 'claude-sonnet-5-5',
      targetEffort: 'max',
      hasLaunchMutation: true,
      launchUpdate: { model: 'claude-sonnet-5-5', options: { fastMode: 'true', effort: 'max' } }
    })

    const modelChanged = computeBotLaunchUpdate(baseBot, { model: 'claude-opus-5-5' })
    expect(modelChanged).toMatchObject({
      targetModel: 'claude-opus-5-5',
      targetEffort: undefined,
      hasLaunchMutation: true,
      launchUpdate: { model: 'claude-opus-5-5' }
    })

    const clearedEffort = computeBotLaunchUpdate(baseBot, { clearEffort: true })
    expect(clearedEffort).toMatchObject({
      targetModel: 'claude-sonnet-5-5',
      targetEffort: undefined,
      hasLaunchMutation: true,
      launchUpdate: { model: 'claude-sonnet-5-5', options: { fastMode: 'true' } }
    })

    const fallbackOnly = computeBotLaunchUpdate(baseBot, {})
    expect(fallbackOnly.hasLaunchMutation).toBe(false)
  })
})

describe('validateBotModelEffort', () => {
  it('validates against live model catalog and falls back to static catalog when unknown', async () => {
    const liveClient = {
      call: vi.fn().mockImplementation(async (_method, params: { agent: string }) => ({
        id: '1',
        ok: true,
        _meta: { runtimeId: 'r1' },
        result:
          params.agent === 'claude'
            ? {
                origin: 'probe',
                models: [
                  {
                    id: 'claude-sonnet-5-5',
                    label: 'Sonnet 5.5',
                    isDefault: false,
                    efforts: [
                      { value: 'low', label: 'Low' },
                      { value: 'medium', label: 'Medium' },
                      { value: 'high', label: 'High' },
                      { value: 'xhigh', label: 'Extra high' },
                      { value: 'max', label: 'Max' }
                    ]
                  }
                ]
              }
            : {
                origin: 'probe',
                models: [
                  {
                    id: 'gemini-4-carbon',
                    label: 'Gemini 4 Carbon',
                    isDefault: false,
                    efforts: [
                      { value: 'low', label: 'Low' },
                      { value: 'medium', label: 'Medium' },
                      { value: 'high', label: 'High' }
                    ]
                  }
                ]
              }
      }))
    }

    await expect(
      validateBotModelEffort(liveClient, {
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        effort: 'high'
      })
    ).resolves.toBeUndefined()
    await expect(
      validateBotModelEffort(liveClient, {
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        effort: 'max'
      })
    ).resolves.toBeUndefined()
    await expect(
      validateBotModelEffort(liveClient, {
        agent: 'antigravity',
        model: 'gemini-4-carbon',
        effort: 'medium'
      })
    ).resolves.toBeUndefined()
    await expect(
      validateBotModelEffort(liveClient, {
        agent: 'antigravity',
        model: 'gemini-4-carbon',
        effort: 'max'
      })
    ).rejects.toThrow(
      'Model "gemini-4-carbon" on antigravity does not support effort "max". Supported efforts: low, medium, high.'
    )

    const unknownClient = {
      call: vi.fn().mockResolvedValue({
        id: '2',
        ok: true,
        _meta: { runtimeId: 'r1' },
        result: { origin: 'unknown' }
      })
    }
    await expect(
      validateBotModelEffort(unknownClient, {
        agent: 'antigravity',
        model: 'gemini-4-carbon',
        effort: 'max'
      })
    ).rejects.toThrow('does not support effort "max". Supported efforts: low, medium, high.')
  })
})
