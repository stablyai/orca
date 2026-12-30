import { expect, it } from 'vitest'
import { AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import {
  formatAutomationEventTrigger,
  parseAutomationEventTrigger
} from '../automations/automation-event-trigger-spec'
import {
  formatAutomationTriggerOptions,
  parseAutomationEventSource
} from '../automations/automation-trigger-options'
import { CLI_CLIENT_CAPABILITIES } from '../runtime/connection/websocket-transport'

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

it('tells a paired host that it reads these rules, which are left out of the list otherwise', () => {
  expect(CLI_CLIENT_CAPABILITIES).toContain(AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY)
})
