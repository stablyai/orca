import { expect, it } from 'vitest'
import {
  formatAutomationEventTrigger,
  parseAutomationEventTrigger
} from '../automations/automation-event-trigger-spec'
import {
  formatAutomationTriggerOptions,
  parseAutomationEventSource
} from '../automations/automation-trigger-options'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const CHANNEL = `teams:${COMPANY}:19%3Aharbor%40thread.tacv2`
const heron = {
  name: 'Heron',
  teamsCompanies: [{ companyId: COMPANY, state: 'installed' as const, since: 1 }]
}

it('offers what starts an automation in Teams only where Orca Cloud sends it', () => {
  for (const hidden of [
    formatAutomationTriggerOptions(),
    formatAutomationTriggerOptions(undefined, { ...heron, teamsEvents: false })
  ]) {
    expect(hidden).not.toMatch(/teams\.(?:message|mentioned)/)
  }
  expect(() => parseAutomationEventSource('pigeon')).toThrow(/^(?!.*teams)/)
  const offered = formatAutomationTriggerOptions('teams', { ...heron, teamsEvents: true })
  expect(offered).toContain('teams.message  when a person posts in a channel')
  expect(offered).toContain('teams.mentioned  when your owner is mentioned')
  expect(formatAutomationTriggerOptions('teams', { name: 'Wren', teamsEvents: true })).toContain(
    'none of these start Wren'
  )
})

it('reads a rule about a channel and one thread in it, and writes it the same way', () => {
  const written = `teams.message in=${CHANNEL} contains=boats subject=${CHANNEL}:1700000000000`
  const rule = parseAutomationEventTrigger(written)
  expect(rule).toMatchObject({ source: 'teams', event: 'message', in: [CHANNEL] })
  expect(formatAutomationEventTrigger(rule)).toBe(written)
  expect(() => parseAutomationEventTrigger('teams.reaction')).toThrow(/Unknown event/)
})
