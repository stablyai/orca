import { expect, it } from 'vitest'
import { botReportsToTarget } from './bot-set-reports-to'

it('reads owner as a clear whatever a bot is called, and bot:<name or id> as that bot', () => {
  const desk = { id: 'owner', name: 'Desk' }
  const named = { id: 'b2', name: 'Owner' }
  const lead = { id: 'b3', name: 'Lead' }
  const prefixed = { id: 'b4', name: 'Bot: Ops' }
  const bots = [desk, named, lead, prefixed]

  expect(botReportsToTarget(bots, 'owner')).toBeNull()
  expect(botReportsToTarget(bots, 'OWNER')).toBeNull()
  // An id is matched before a name, so the bot with that id is reachable beside one named so.
  expect(botReportsToTarget(bots, 'bot:owner')).toBe(desk)
  expect(botReportsToTarget(bots, 'bot:b2')).toBe(named)
  expect(botReportsToTarget([named, lead], 'bot:owner')).toBe(named)
  expect(botReportsToTarget(bots, 'lead')).toBe(lead)
  expect(botReportsToTarget(bots, 'bot: ops')).toBe(prefixed)
  expect(() => botReportsToTarget(bots, 'bot:nobody')).toThrow()
})
