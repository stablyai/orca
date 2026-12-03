import { expect, it, vi } from 'vitest'
import { launchInputsRefreshDue } from '../native-chat/agent-session-wire/delivery/structured-agent-session-delivery-loop-deps'
import { botLaunchedTurnRules, botTurnRuleDelivery } from './bot-turn-rules-update'
import type * as BotTurnMemoryUpdate from './bot-turn-memory-update'

const counter = vi.hoisted(() => ({ hashes: 0 }))

vi.mock('./bot-turn-memory-update', async (importOriginal) => {
  const original = await importOriginal<typeof BotTurnMemoryUpdate>()
  return {
    ...original,
    botTurnFingerprint: (text: string | null) => {
      counter.hashes++
      return original.botTurnFingerprint(text)
    }
  }
})

it.each([12, 120])('hashes each rename once across %i kept replay checks', async (checks) => {
  let name = 'Scout'
  let replayAcked = false
  let orcaRules = botLaunchedTurnRules({
    block: 'Current tool and bot rules.\n'.repeat(1_000),
    name,
    delivered: true,
    recorded: null,
    rebuilt: false,
    refreshAtLaunch: true
  })
  const rules = botTurnRuleDelivery(
    () => ({ botId: 'bot', orcaRules }),
    () => name,
    (_, next) => {
      orcaRules = next
    }
  )
  const launched = rules.launchedInstructions('session')!
  const due = launchInputsRefreshDue(
    undefined,
    async () => false,
    (id) => rules.launchInstructionsChanged(id, launched.key),
    () => (replayAcked ? undefined : false)
  )

  counter.hashes = 0
  name = 'Tracker'
  for (let check = 0; check < checks; check++) {
    expect(await due('session', 'wake')).toBe('pending')
  }
  expect(counter.hashes).toBe(1)
  name = 'Pathfinder'
  expect(await due('session', 'wake')).toBe('pending')
  replayAcked = true
  expect(await due('session', 'wake')).toBe('due')
  expect(counter.hashes).toBe(2)
  expect(rules.launchedInstructions('session')).toEqual(launched)
})
