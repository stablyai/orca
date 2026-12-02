import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botChatInputsKey, type BotChatInputs } from './bot-chat-tree-base'
import { BotChatTreeFullChecks } from './bot-chat-tree-full-checks'
import { makeTestBot } from './bot.test-fixture'

function makeRun(overrides: Partial<AutomationRun> & { id: string }): AutomationRun {
  return {
    automationId: 'auto-1',
    title: 'Run',
    workspaceId: null,
    sessionKind: 'chat',
    chatSessionId: null,
    terminalPaneKey: null,
    status: 'skipped_precheck',
    trigger: 'scheduled',
    scheduledFor: 1_000,
    startedAt: 1_000,
    ...overrides
  } as AutomationRun
}

describe('botChatInputsKey', () => {
  it('ignores inert automation runs without a chatSessionId or terminalPaneKey', () => {
    const bot = makeTestBot({ id: 'bot-1' })
    const baseInputs: BotChatInputs = {
      bot,
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      links: [],
      automationById: new Map(),
      runs: []
    }
    const withInertRuns: BotChatInputs = {
      ...baseInputs,
      runs: [makeRun({ id: 'run-skip-1' }), makeRun({ id: 'run-skip-2' })]
    }
    const withChatRun: BotChatInputs = {
      ...withInertRuns,
      runs: [...withInertRuns.runs, makeRun({ id: 'run-chat-1', chatSessionId: 'session-1' })]
    }
    const withPaneRun: BotChatInputs = {
      ...withInertRuns,
      runs: [...withInertRuns.runs, makeRun({ id: 'run-pane-1', terminalPaneKey: 'tab-1:leaf-1' })]
    }

    expect(botChatInputsKey(withInertRuns)).toBe(botChatInputsKey(baseInputs))
    expect(botChatInputsKey(withChatRun)).not.toBe(botChatInputsKey(baseInputs))
    expect(botChatInputsKey(withPaneRun)).not.toBe(botChatInputsKey(baseInputs))
  })
})

describe('BotChatTreeFullChecks', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('spaces dueAll() checks across separate timer turns instead of running all bots back-to-back at delay 0', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    const verified: string[] = []
    const checks = new BotChatTreeFullChecks({
      idle: () => true,
      now: () => Date.now(),
      verify: (botId) => {
        verified.push(botId)
        return 5
      }
    })
    try {
      checks.track('bot-1')
      checks.track('bot-2')
      checks.track('bot-3')
      checks.noteChange()
      checks.dueAll()

      // At the end of the 60s quiet window, only one bot runs; the rest wait for a later timer turn.
      vi.advanceTimersByTime(60_000)
      expect(verified).toEqual(['bot-1'])

      // After advancing past the inter-bot spacing, the remaining bots complete in order.
      vi.advanceTimersByTime(10_000)
      expect(verified).toEqual(['bot-1', 'bot-2', 'bot-3'])
    } finally {
      checks.dispose()
    }
  })
})
