import { describe, expect, it } from 'vitest'
import { AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY } from '../../../src/shared/automations/automation-runtime-capabilities'
import {
  automationCreateParams,
  automationDraftPatch,
  automationUpdateParams,
  newAutomationDraft
} from './automation-draft'
import {
  assertAutomationCreateRetryScheduleSpreadSupported,
  assertAutomationDraftScheduleSpreadSupported,
  assertScheduleSpreadWriteHostCurrent,
  AutomationScheduleSpreadUpdateRequiredError
} from './automation-schedule-spread-gate'
import { automationSchema, type MobileAutomation } from './automation-reply-schema'
import type { AutomationTargets } from './automation-target-inventory'
import { automationErrorMessage } from './automation-error'
import type { Translate } from '../i18n/mobile-i18n'

const saved: MobileAutomation = {
  id: 'a1',
  name: 'Hourly',
  prompt: 'Run.',
  agentId: 'claude',
  projectId: 'p1',
  workspaceMode: 'new_per_run',
  workspaceId: null,
  enabled: true,
  timezone: 'UTC',
  rrule: 'FREQ=HOURLY;BYMINUTE=0',
  dtstart: 0,
  nextRunAt: 0,
  baseBranch: null,
  reuseSession: false,
  precheck: null,
  missedRunGraceMinutes: 720,
  skipScheduleSpread: true
}

describe('mobile schedule spread draft', () => {
  it('loads the saved opt-out and patches only its toggle', () => {
    const draft = newAutomationDraft(saved)
    expect(draft.skipScheduleSpread).toBe(true)
    expect(automationDraftPatch({ ...draft, skipScheduleSpread: false }, draft)).toEqual({
      skipScheduleSpread: false
    })
    expect(automationDraftPatch(draft, draft)).toEqual({})
  })

  it('defaults to spread when the host sends no opt-out', () => {
    expect(newAutomationDraft({ ...saved, skipScheduleSpread: undefined }).skipScheduleSpread).toBe(
      false
    )
  })

  it('keeps the opt-out through the reply schema', () => {
    expect(automationSchema.parse(saved).skipScheduleSpread).toBe(true)
    expect(
      automationSchema.parse({ ...saved, skipScheduleSpread: undefined }).skipScheduleSpread
    ).toBe(undefined)
  })
})

describe('mobile schedule spread submission gate', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the no-retarget update path reads no targets.
  const targets = { setups: [], workspaces: [], sshTargets: [] } as unknown as AutomationTargets
  const unsupported = /scheduled time instead of spreading/
  const supported = [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY]

  it('refuses a persisted-true draft on an unsupported host before any update payload exists', () => {
    const original = newAutomationDraft({ ...saved, skipScheduleSpread: false })
    // As restored from the persisted editor draft after the capability was lost.
    const restored = { ...original, skipScheduleSpread: true }
    expect(() => automationUpdateParams('a1', restored, original, targets, [])).toThrow(unsupported)
    expect(() => automationCreateParams(restored, targets, undefined, [])).toThrow(unsupported)
    expect(() => assertAutomationDraftScheduleSpreadSupported(restored, [])).toThrow(unsupported)
  })

  it('submits the opt-out on a supported host', () => {
    const original = newAutomationDraft({ ...saved, skipScheduleSpread: false })
    const restored = { ...original, skipScheduleSpread: true }
    expect(automationUpdateParams('a1', restored, original, targets, supported)).toEqual({
      id: 'a1',
      updates: { skipScheduleSpread: true }
    })
    expect(assertAutomationDraftScheduleSpreadSupported(restored, supported)).toBeUndefined()
  })

  it('submits false or absent opt-outs on an unsupported host without failing', () => {
    const original = newAutomationDraft({ ...saved, skipScheduleSpread: false })
    expect(automationUpdateParams('a1', original, original, targets, [])).toEqual({
      id: 'a1',
      updates: {}
    })
    expect(assertAutomationDraftScheduleSpreadSupported(original, [])).toBeUndefined()
  })

  it('refuses a retry whose cached params carry the opt-out after the draft was edited to false', () => {
    const cachedTrue = { skipScheduleSpread: true }
    const editedToFalse = { skipScheduleSpread: false }
    expect(() =>
      assertAutomationCreateRetryScheduleSpreadSupported(cachedTrue, editedToFalse, [])
    ).toThrow(unsupported)
    expect(() =>
      assertAutomationCreateRetryScheduleSpreadSupported({}, editedToFalse, [])
    ).not.toThrow()
  })

  it('allows a retry with cached opt-out params while the host still supports it', () => {
    expect(() =>
      assertAutomationCreateRetryScheduleSpreadSupported(
        { skipScheduleSpread: true },
        { skipScheduleSpread: false },
        supported
      )
    ).not.toThrow()
  })

  it('refuses a true submit on a stale snapshot even when its capabilities claim support', () => {
    const original = newAutomationDraft({ ...saved, skipScheduleSpread: false })
    const restored = { ...original, skipScheduleSpread: true }
    expect(() =>
      automationUpdateParams('a1', restored, original, targets, supported, false)
    ).toThrow(unsupported)
    expect(() => automationCreateParams(restored, targets, undefined, supported, false)).toThrow(
      unsupported
    )
    expect(() =>
      assertAutomationCreateRetryScheduleSpreadSupported(
        { skipScheduleSpread: true },
        { skipScheduleSpread: false },
        supported,
        false
      )
    ).toThrow(unsupported)
  })

  it('refuses an explicit false clear of a saved opt-out without current support', () => {
    const original = newAutomationDraft(saved)
    const cleared = { ...original, skipScheduleSpread: false }
    expect(() => automationUpdateParams('a1', cleared, original, targets, [])).toThrow(unsupported)
    expect(automationUpdateParams('a1', cleared, original, targets, supported)).toEqual({
      id: 'a1',
      updates: { skipScheduleSpread: false }
    })
    expect(() =>
      assertAutomationDraftScheduleSpreadSupported(cleared, supported, {
        previousSkipScheduleSpread: true,
        snapshotCurrent: false
      })
    ).toThrow(unsupported)
  })

  it('keeps the update-Orca hint when the refusal is shown', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this stub matches the Translate call shape used here.
    const t = ((key: string) => key) as unknown as Translate
    expect(automationErrorMessage(new AutomationScheduleSpreadUpdateRequiredError(), t)).toBe(
      'automations.mobile.scheduleSpreadOptOutUpdateRequired'
    )
  })

  it('binds a gated write to the runtime the snapshot was read from', () => {
    expect(() =>
      assertScheduleSpreadWriteHostCurrent('runtime-a', {
        runtimeId: 'runtime-a',
        capabilities: supported
      })
    ).not.toThrow()
    expect(() =>
      assertScheduleSpreadWriteHostCurrent('runtime-a', {
        runtimeId: 'runtime-b',
        capabilities: supported
      })
    ).toThrow(unsupported)
    expect(() =>
      assertScheduleSpreadWriteHostCurrent('runtime-a', {
        runtimeId: 'runtime-a',
        capabilities: []
      })
    ).toThrow(unsupported)
    expect(() => assertScheduleSpreadWriteHostCurrent('runtime-a', null)).toThrow(unsupported)
    expect(() =>
      assertScheduleSpreadWriteHostCurrent(undefined, { capabilities: supported })
    ).not.toThrow()
  })

  it('allows a fresh false submit after capability loss, and refuses the reverse edit', () => {
    expect(() =>
      assertAutomationCreateRetryScheduleSpreadSupported(
        { skipScheduleSpread: false },
        { skipScheduleSpread: false },
        []
      )
    ).not.toThrow()
    expect(() =>
      assertAutomationCreateRetryScheduleSpreadSupported(
        { skipScheduleSpread: false },
        { skipScheduleSpread: true },
        []
      )
    ).toThrow(unsupported)
  })
})
