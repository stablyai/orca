import { expect, it } from 'vitest'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import type { BotAgent } from '../../shared/bot-types'
import { assertBotPlacesUnchanged } from '../automations/bot-automation-place-refs'
import { syncBotAutomationAgents, type BotAutomationAgentPatch } from './bot-automation-agent-sync'

type Row = {
  id: string
  name: string
  agentId: BotAgent
  enabled: boolean
  bot: AutomationBotTarget
}

const bot = {
  id: 'bot:fixture',
  agent: 'antigravity' as const,
  launch: { model: 'fixture/new-model', options: { effort: 'high' } }
}

function automation(id: string, agentId: BotAgent, enabled: boolean, pinned?: BotAgent): Row {
  return {
    id,
    name: `Fixture ${id}`,
    agentId,
    enabled,
    bot: {
      botId: bot.id,
      runsIn: 'new',
      resultsTo: 'none',
      ...(pinned ? { agentSetup: { agent: pinned, launch: { model: 'fixture/old-model' } } } : {})
    }
  }
}

function store(rows: Row[]) {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const update = async (
    id: string,
    patch: BotAutomationAgentPatch,
    since?: Pick<Automation, 'on' | 'bot'>
  ) => {
    const current = byId.get(id)!
    assertBotPlacesUnchanged(current, since)
    byId.set(id, { ...current, ...patch, bot: patch.bot ?? current.bot })
  }
  return { byId, update }
}

it('pins enabled and paused automations on the old agent to the new agent and launch, then moves followers', async () => {
  const { byId, update } = store([
    automation('follows', 'codex', true),
    automation('pinned', 'codex', true, 'codex'),
    automation('paused', 'codex', false, 'codex'),
    automation('other', 'claude', true, 'claude')
  ])
  const moves = await syncBotAutomationAgents([...byId.values()], bot, 'codex', update)

  expect(moves).toEqual({ moved: ['Fixture pinned', 'Fixture paused'], refused: [] })
  for (const id of ['pinned', 'paused']) {
    expect(byId.get(id)).toMatchObject({
      agentId: 'antigravity',
      bot: { agentSetup: { agent: 'antigravity', launch: bot.launch } }
    })
  }
  expect(byId.get('follows')).toMatchObject({ agentId: 'antigravity', bot: { botId: bot.id } })
  expect(byId.get('follows')!.bot.agentSetup).toBeUndefined()
  expect(byId.get('other')!.bot.agentSetup).toEqual({
    agent: 'claude',
    launch: { model: 'fixture/old-model' }
  })
})

it('refuses, not overwrites, a pin repinned since it was read, and leaves followers until a rerun', async () => {
  const { byId, update } = store([
    automation('follows', 'codex', true),
    automation('first', 'codex', true, 'codex'),
    automation('repinned', 'codex', true, 'codex')
  ])
  const snapshot = [...byId.values()]
  const repin = byId.get('repinned')!
  byId.set('repinned', {
    ...repin,
    agentId: 'gemini',
    bot: { ...repin.bot, agentSetup: { agent: 'gemini' } }
  })

  const moves = await syncBotAutomationAgents(snapshot, bot, 'codex', update)

  expect(moves).toEqual({ moved: ['Fixture first'], refused: ['Fixture repinned'] })
  expect(byId.get('repinned')!.bot.agentSetup).toEqual({ agent: 'gemini' })
  expect(byId.get('follows')!.agentId).toBe('codex')

  // The rerun reads the repin as a pin to another agent and the moved one as already moved.
  const rerun = await syncBotAutomationAgents([...byId.values()], bot, 'codex', update)
  expect(rerun).toEqual({ moved: [], refused: [] })
  expect(byId.get('follows')!.agentId).toBe('antigravity')
})
