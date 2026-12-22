import { expect, it } from 'vitest'
import type { AutomationCreateInput } from '../../../../../shared/automations/automation-definition'
import { makeAutomation } from '../automations-page-fixtures'
import {
  movedAutomationCopyCarriesRequest,
  movedAutomationCopyRequestUpdates
} from './automation-owner-action-runner'

function makeRequest(overrides: Partial<AutomationCreateInput> = {}): AutomationCreateInput {
  const base = makeAutomation()
  return {
    name: base.name,
    prompt: base.prompt,
    agentId: base.agentId,
    projectId: base.projectId,
    workspaceMode: base.workspaceMode,
    timezone: base.timezone,
    rrule: base.rrule,
    dtstart: base.dtstart,
    ...overrides
  }
}

it('does not carry the request when the copy kept an earlier agent or precheck', () => {
  const copy = makeAutomation({
    precheck: { command: 'gh pr list', timeoutSeconds: 120 }
  })
  expect(movedAutomationCopyCarriesRequest(copy, makeRequest({ agentId: 'codex' }))).toBe(false)
  expect(movedAutomationCopyCarriesRequest(copy, makeRequest())).toBe(false)
  expect(
    movedAutomationCopyCarriesRequest(
      copy,
      makeRequest({ precheck: { command: 'gh pr list', timeoutSeconds: 30 } })
    )
  ).toBe(false)
  expect(
    movedAutomationCopyCarriesRequest(
      copy,
      makeRequest({ precheck: { command: ' gh pr list ', timeoutSeconds: 120 } })
    )
  ).toBe(true)
  expect(movedAutomationCopyCarriesRequest(makeAutomation(), makeRequest())).toBe(true)
})

it('carries the request when an older destination omits the named-zone flag', () => {
  const copy = makeAutomation()
  delete copy.timezoneExplicit
  expect(movedAutomationCopyCarriesRequest(copy, makeRequest({ timezoneExplicit: true }))).toBe(
    true
  )
  expect(
    movedAutomationCopyCarriesRequest(makeAutomation({ timezoneExplicit: true }), makeRequest())
  ).toBe(false)
})

it('clears the named-zone flag and execution settings only where the copy differs', () => {
  const copy = makeAutomation({
    agentId: 'claude',
    precheck: { command: 'gh pr list', timeoutSeconds: 120 },
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1
  })
  const cleared = movedAutomationCopyRequestUpdates(makeRequest({ agentId: 'codex' }), copy)
  expect(cleared.timezoneExplicit).toBe(false)
  expect(cleared.precheck).toBeNull()
  expect(cleared.agentId).toBe('codex')
  expect(cleared).not.toHaveProperty('rrule')
  expect(cleared).not.toHaveProperty('dtstart')

  const changed = movedAutomationCopyRequestUpdates(
    makeRequest({ rrule: 'FREQ=WEEKLY;BYDAY=MO', dtstart: 2 }),
    copy
  )
  expect(changed.rrule).toBe('FREQ=WEEKLY;BYDAY=MO')
  expect(changed.dtstart).toBe(2)
  expect(changed).not.toHaveProperty('agentId')
})
