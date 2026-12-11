import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../../src/shared/automation-event-triggers'
import type { MobileAutomationRow } from '../../automations/automation-reply-schema'
import { buildHomeAutomationList } from './home-automation-list'

const SELF: MobileAutomationRow['item']['selector'] = { kind: 'self' }

function row(
  id: string,
  overrides: Partial<MobileAutomationRow['automation']> = {},
  lastRunStatus: string | null = null
): MobileAutomationRow {
  return {
    automation: {
      id,
      name: id,
      prompt: '',
      agentId: 'claude',
      projectId: 'p',
      workspaceMode: 'new_per_run',
      workspaceId: null,
      enabled: true,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000,
      nextRunAt: 1_700_000_000_000,
      baseBranch: null,
      reuseSession: false,
      precheck: null,
      missedRunGraceMinutes: 30,
      ...overrides
    },
    item: { automationId: id, selector: SELF, usageSummary: { lastRunStatus } }
  }
}

const WAIT = { once: { by: 1_700_000_500_000 }, ...EVENT_ONLY_SCHEDULE }
const PAST_WAIT = { once: { by: 1_699_999_000_000 }, ...EVENT_ONLY_SCHEDULE }
const ROWS = [
  row('later', { nextRunAt: 1_700_000_900_000 }),
  row('sooner', { nextRunAt: 1_700_000_100_000 }),
  row('failed', {}, 'dispatch_failed'),
  row('off', { enabled: false }),
  row('waiting', WAIT),
  row('ran-wait', PAST_WAIT, 'completed'),
  row('missed-wait', WAIT, 'skipped_missed')
]
const view: Parameters<typeof buildHomeAutomationList>[1] = {
  query: '',
  kind: 'all',
  doneOpen: false,
  now: 1_700_000_000_000,
  projectName: () => undefined
}
const keys = (items: ReturnType<typeof buildHomeAutomationList>) => items.map((item) => item.key)

describe('buildHomeAutomationList', () => {
  it('groups by attention, next run, paused, and folds waits that already ran under Done', () => {
    expect(keys(buildHomeAutomationList(ROWS, view))).toEqual([
      'heading:attention',
      'failed',
      'heading:active',
      'sooner',
      'missed-wait',
      'waiting',
      'later',
      'heading:paused',
      'off',
      'heading:done'
    ])
  })

  it('shows Done when opened, and a search opens it too', () => {
    expect(keys(buildHomeAutomationList(ROWS, { ...view, doneOpen: true })).slice(-2)).toEqual([
      'heading:done',
      'ran-wait'
    ])
    expect(keys(buildHomeAutomationList(ROWS, { ...view, query: 'RAN' }))).toEqual([
      'heading:done',
      'ran-wait'
    ])
  })

  it('keeps a wait armed after a manual run before its time, and files a fired one as Done', () => {
    const armed = row('armed', WAIT, 'completed')
    const fired = { ...row('fired', WAIT), fired: true }
    expect(keys(buildHomeAutomationList([armed, fired], { ...view, doneOpen: true }))).toEqual([
      'heading:active',
      'armed',
      'heading:done',
      'fired'
    ])
  })

  it('keeps a wait whose run failed in Needs attention rather than Done', () => {
    const failed = { ...row('failed', WAIT, 'dispatch_failed'), fired: true }
    expect(keys(buildHomeAutomationList([failed], { ...view, doneOpen: true }))).toEqual([
      'heading:attention',
      'failed'
    ])
  })

  it('filters by kind', () => {
    const once = buildHomeAutomationList(ROWS, { ...view, kind: 'once', doneOpen: true })
    expect(keys(once)).toEqual([
      'heading:active',
      'missed-wait',
      'waiting',
      'heading:done',
      'ran-wait'
    ])
    const repeating = buildHomeAutomationList(ROWS, { ...view, kind: 'repeating' })
    expect(keys(repeating)).not.toContain('waiting')
  })
})
