import { expect, it } from 'vitest'
import type { AutomationEventTrigger } from '../../shared/automation-event-triggers'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import type { BotAgent } from '../../shared/bot-types'
import { botAutomationSetup } from '../../shared/bots/bot-agent-setup'
import { assertBotPlacesUnchanged } from '../automations/bot-automation-place-refs'
import {
  syncBotAutomationAgents,
  withBotAutomationAgents,
  type BotAutomationAgentPatch
} from './bot-automation-agent-sync'

type StoredFixture = Pick<Automation, 'id' | 'agentId' | 'enabled'> & {
  bot: AutomationBotTarget
  on?: AutomationEventTrigger[]
}

const botBase = { id: 'bot:fixture', agent: 'antigravity' as const }

function automation(
  id: string,
  agentId: BotAgent,
  enabled: boolean,
  pinned?: BotAgent,
  on?: AutomationEventTrigger[]
): StoredFixture {
  return {
    id,
    agentId,
    enabled,
    ...(on ? { on } : {}),
    bot: {
      botId: botBase.id,
      runsIn: 'new',
      resultsTo: 'none',
      ...(pinned
        ? {
            agentSetup: {
              agent: pinned,
              launch: { model: 'fixture/old-model', options: { effort: 'low' } }
            }
          }
        : {})
    }
  }
}

function applyPatch(current: StoredFixture, patch: BotAutomationAgentPatch): StoredFixture {
  return {
    ...current,
    agentId: patch.agentId,
    ...(patch.bot ? { bot: patch.bot } : {})
  }
}

it('moves followers and enabled/paused pins to follow the bot’s new model and effort, and leaves other pins alone', async () => {
  const botWithLaunch = {
    ...botBase,
    launch: { model: 'fixture/new-model', options: { effort: 'high' } }
  }
  const rows = new Map<string, StoredFixture>(
    [
      automation('follows', 'codex', true),
      automation('pinned-old', 'codex', true, 'codex'),
      automation('pinned-old-off', 'codex', false, 'codex'),
      automation('pinned-other', 'claude', true, 'claude')
    ].map((entry) => [entry.id, entry])
  )

  const result = await syncBotAutomationAgents(
    [...rows.values()],
    botWithLaunch,
    ['codex'],
    async (id, patch, since) => {
      const current = rows.get(id)!
      assertBotPlacesUnchanged(current, since)
      rows.set(id, applyPatch(current, patch))
    },
    (id) => rows.get(id)
  )

  expect(result).toEqual({ moved: 2, failed: 0 })
  for (const id of ['follows', 'pinned-old', 'pinned-old-off']) {
    const updated = rows.get(id)!
    expect(updated.agentId).toBe('antigravity')
    expect(updated.bot.agentSetup).toBeUndefined()
    expect(botAutomationSetup(updated.bot, botWithLaunch)).toEqual({
      agent: 'antigravity',
      launch: { model: 'fixture/new-model', options: { effort: 'high' } },
      own: false
    })
  }
  expect(botAutomationSetup(rows.get('pinned-other')!.bot, botWithLaunch)).toEqual({
    agent: 'claude',
    launch: { model: 'fixture/old-model', options: { effort: 'low' } },
    own: true
  })
})

it('uses the new agent’s defaults when the bot switches without --model or --effort', async () => {
  const rows = new Map<string, StoredFixture>([
    ['pinned-old', automation('pinned-old', 'codex', true, 'codex')]
  ])
  const result = await syncBotAutomationAgents(
    [...rows.values()],
    botBase,
    ['codex'],
    async (id, patch, since) => {
      const current = rows.get(id)!
      assertBotPlacesUnchanged(current, since)
      rows.set(id, applyPatch(current, patch))
    },
    (id) => rows.get(id)
  )

  expect(result).toEqual({ moved: 1, failed: 0 })
  expect(botAutomationSetup(rows.get('pinned-old')!.bot, botBase)).toEqual({
    agent: 'antigravity',
    own: false
  })
})

it('moves nothing when the agent did not change', async () => {
  const written: string[] = []
  const result = await syncBotAutomationAgents(
    [automation('pinned', 'antigravity', true, 'antigravity')],
    botBase,
    ['antigravity'],
    async (id) => {
      written.push(id)
    }
  )
  expect(result).toEqual({ moved: 0, failed: 0 })
  expect(written).toEqual([])
})

it('does not overwrite a pin concurrently repinned to another agent, and retries an unrelated trigger edit', async () => {
  const rows = new Map<string, StoredFixture>(
    [
      automation('first', 'codex', true, 'codex'),
      automation('repinned', 'codex', true, 'codex'),
      automation('rules-edited', 'codex', true, 'codex', [
        { id: 'rule-1', source: 'slack', event: 'mentioned' }
      ])
    ].map((entry) => [entry.id, entry])
  )
  const snapshot = [...rows.values()]

  const result = await syncBotAutomationAgents(
    snapshot,
    botBase,
    ['codex'],
    async (id, patch, since) => {
      const current = rows.get(id)!
      assertBotPlacesUnchanged(current, since)
      rows.set(id, applyPatch(current, patch))
      if (id === 'first') {
        // Concurrent edits land after the initial read and before the loop reaches these two rows.
        const repinned = rows.get('repinned')!
        rows.set('repinned', {
          ...repinned,
          agentId: 'gemini',
          bot: { ...repinned.bot, agentSetup: { agent: 'gemini' } }
        })
        const edited = rows.get('rules-edited')!
        rows.set('rules-edited', {
          ...edited,
          on: [{ id: 'rule-1', source: 'slack', event: 'mentioned', in: ['C01234567'] }]
        })
      }
    },
    (id) => rows.get(id)
  )

  expect(result).toEqual({ moved: 2, failed: 0 })
  expect(rows.get('repinned')!.agentId).toBe('gemini')
  expect(rows.get('repinned')!.bot.agentSetup).toEqual({ agent: 'gemini' })
  expect(rows.get('rules-edited')!.agentId).toBe('antigravity')
  expect(rows.get('rules-edited')!.bot.agentSetup).toBeUndefined()
  expect(rows.get('rules-edited')!.on).toEqual([
    { id: 'rule-1', source: 'slack', event: 'mentioned', in: ['C01234567'] }
  ])
})

it('reports failed writes while moving the rest, and finishes unfinished pin migrations on load', async () => {
  const rows = new Map<string, StoredFixture>(
    [
      automation('refused', 'codex', true, 'codex'),
      automation('follows', 'codex', true),
      automation('pinned-old', 'codex', true, 'codex'),
      automation('pinned-other', 'claude', true, 'claude')
    ].map((entry) => [entry.id, entry])
  )

  const result = await syncBotAutomationAgents(
    [...rows.values()],
    botBase,
    ['codex'],
    async (id, patch, since) => {
      if (id === 'refused') {
        throw new Error('refused')
      }
      const current = rows.get(id)!
      assertBotPlacesUnchanged(current, since)
      rows.set(id, applyPatch(current, patch))
    },
    (id) => rows.get(id)
  )

  expect(result).toEqual({ moved: 1, failed: 1 })
  expect(rows.get('refused')!.bot.agentSetup?.agent).toBe('codex')
  expect(rows.get('follows')!.agentId).toBe('antigravity')
  expect(rows.get('pinned-old')!.agentId).toBe('antigravity')

  // Simulate restart after crash/partial move: the bot persisted migratingAutomationsFrom.
  const botOnDisk = {
    ...botBase,
    launch: { model: 'fixture/new-model', options: { effort: 'high' } },
    migratingAutomationsFrom: ['codex' as const]
  }
  let markedChanged = false
  const recovered = withBotAutomationAgents([...rows.values()], [botOnDisk], () => {
    markedChanged = true
  })

  expect(markedChanged).toBe(true)
  const recoveredRefused = recovered.find((entry) => entry.id === 'refused')!
  expect(recoveredRefused.agentId).toBe('antigravity')
  expect(recoveredRefused.bot.agentSetup).toBeUndefined()
  expect(botAutomationSetup(recoveredRefused.bot, botOnDisk)).toEqual({
    agent: 'antigravity',
    launch: { model: 'fixture/new-model', options: { effort: 'high' } },
    own: false
  })
  expect(recovered.find((entry) => entry.id === 'pinned-other')!.bot.agentSetup?.agent).toBe(
    'claude'
  )
})
