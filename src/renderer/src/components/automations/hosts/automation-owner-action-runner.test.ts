import {
  applyAutomationLaunchSetupPatch,
  automationWithLaunchSetup
} from '../../../../../shared/automations/launch/automation-launch-setup'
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

it('reconciles stale workspace, anchor and launch setup before accepting a moved copy', () => {
  const copy = makeAutomation({ agentId: 'claude', surface: 'terminal', dtstart: 1 })
  const request = makeRequest({
    agentId: 'codex',
    workspaceMode: 'existing',
    workspaceId: 'workspace-2',
    reuseSession: true,
    dtstart: 2,
    launchSetupPatch: { surface: 'chat' }
  })
  expect(movedAutomationCopyCarriesRequest(copy, request)).toBe(false)
  const updates = movedAutomationCopyRequestUpdates(request, copy)
  expect(updates).toMatchObject({
    agentId: 'codex',
    workspaceMode: 'existing',
    workspaceId: 'workspace-2',
    baseBranch: null,
    reuseSession: true,
    dtstart: 2,
    launchSetupPatch: { surface: 'chat' }
  })
  const setup = applyAutomationLaunchSetupPatch(updates, copy)
  const reconciled = automationWithLaunchSetup({
    ...copy,
    ...setup,
    dtstart: 2,
    workspaceMode: 'existing',
    workspaceId: 'workspace-2',
    baseBranch: null,
    reuseSession: true
  })
  expect(movedAutomationCopyCarriesRequest(reconciled, request)).toBe(true)
  expect(movedAutomationCopyCarriesRequest(reconciled, { ...request, dtstart: 3 })).toBe(false)
  expect(movedAutomationCopyCarriesRequest(reconciled, { ...request, workspaceId: 'other' })).toBe(
    false
  )
  expect(
    movedAutomationCopyCarriesRequest(reconciled, {
      ...request,
      launchSetupPatch: { surface: 'terminal' }
    })
  ).toBe(false)
})

it('compares normalized branch, reuse and legacy arguments', () => {
  const request = makeRequest({ baseBranch: 'main', extraAgentArgs: '   ' })
  const copy = makeAutomation({ baseBranch: 'main' })
  expect(movedAutomationCopyCarriesRequest(copy, request)).toBe(true)
  expect(movedAutomationCopyCarriesRequest(copy, { ...request, baseBranch: 'other' })).toBe(false)
  expect(
    movedAutomationCopyCarriesRequest(copy, { ...request, extraAgentArgs: '--model opus' })
  ).toBe(false)
})

it('preserves grace and supports legacy terminal copies and agent changes', () => {
  const copy = makeAutomation({ missedRunGraceMinutes: 720 })
  const request = makeRequest({
    missedRunGraceMinutes: 60,
    launchSetupPatch: { surface: 'terminal' }
  })
  expect(movedAutomationCopyCarriesRequest(copy, request)).toBe(false)
  expect(movedAutomationCopyRequestUpdates(request, copy).missedRunGraceMinutes).toBe(60)
  expect(movedAutomationCopyCarriesRequest({ ...copy, missedRunGraceMinutes: 60 }, request)).toBe(
    true
  )
  expect(
    movedAutomationCopyCarriesRequest(copy, {
      ...request,
      missedRunGraceMinutes: 720,
      launchSetupPatch: { surface: 'chat' }
    })
  ).toBe(false)
  expect(
    movedAutomationCopyRequestUpdates({ ...request, agentId: 'codex' }, copy).launchSetupPatch
  ).toEqual({ surface: 'terminal' })
})

it('clears legacy arguments from canonical setup when reconciling', () => {
  const copy = makeAutomation({
    agentId: 'claude',
    launchSetup: { surface: 'terminal', extraAgentArgs: '--model opus' }
  })
  const request = makeRequest({ agentId: 'codex', launchSetupPatch: { surface: 'terminal' } })
  const updates = movedAutomationCopyRequestUpdates(request, copy)
  expect(updates.launchSetupPatch).toEqual({
    surface: 'terminal',
    arguments: { kind: 'legacy-extras', value: '' }
  })
  const setup = applyAutomationLaunchSetupPatch(updates, copy)
  expect(setup.extraAgentArgs).toBeUndefined()
})
