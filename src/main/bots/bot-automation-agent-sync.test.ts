import { expect, it } from 'vitest'
import type { BotAgent } from '../../shared/bot-types'
import { syncBotAutomationAgents } from './bot-automation-agent-sync'

const bot = { id: 'bot:fixture', agent: 'antigravity' } as const

function automation(id: string, agentId: BotAgent, enabled: boolean, pinned?: BotAgent) {
  return {
    id,
    agentId,
    enabled,
    bot: {
      botId: bot.id,
      runsIn: 'new' as const,
      resultsTo: 'none' as const,
      ...(pinned ? { agentSetup: { agent: pinned, launch: { model: 'old-model' } } } : {})
    }
  }
}

it('moves followers and enabled pins to the old agent, and leaves other pins alone', async () => {
  const patches: Record<string, unknown> = {}
  const moved = await syncBotAutomationAgents(
    [
      automation('follows', 'codex', true),
      automation('pinned-old', 'codex', true, 'codex'),
      automation('pinned-old-off', 'codex', false, 'codex'),
      automation('pinned-other', 'claude', true, 'claude')
    ],
    bot,
    'codex',
    async (id, patch) => {
      patches[id] = patch
    }
  )
  expect(moved).toBe(2)
  expect(patches).toEqual({
    follows: { agentId: 'antigravity' },
    'pinned-old-off': {
      agentId: 'antigravity',
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'none', agentSetup: { agent: 'antigravity' } }
    },
    'pinned-old': {
      agentId: 'antigravity',
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'none', agentSetup: { agent: 'antigravity' } }
    }
  })
})

it('moves nothing when the agent did not change', async () => {
  const patches: string[] = []
  const moved = await syncBotAutomationAgents(
    [automation('pinned', 'antigravity', true, 'antigravity')],
    bot,
    'antigravity',
    async (id) => {
      patches.push(id)
    }
  )
  expect([moved, patches]).toEqual([0, []])
})

it('keeps moving the rest, and counts only real moves, when one write is refused', async () => {
  const written: string[] = []
  const moved = await syncBotAutomationAgents(
    [
      automation('refused', 'codex', true, 'codex'),
      automation('follows', 'codex', true),
      automation('pinned-old', 'codex', true, 'codex')
    ],
    bot,
    'codex',
    async (id) => {
      if (id === 'refused') {
        throw new Error('refused')
      }
      written.push(id)
    }
  )
  expect([moved, written]).toEqual([1, ['follows', 'pinned-old']])
})
