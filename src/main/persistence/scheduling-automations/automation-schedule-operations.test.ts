import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import { createAutomation } from './automation-definition-operations'
import { updateAutomation } from './automation-definition-update'
import {
  getAutomationScheduleSpreadMs,
  updatedAutomationSchedule
} from './automation-schedule-operations'

const DAY = 24 * 60 * 60 * 1000

describe('updatedAutomationSchedule', () => {
  const dtstart = Date.UTC(2026, 5, 1, 9)
  const paused: Automation = {
    id: 'a1',
    name: 'Daily',
    prompt: 'Run.',
    precheck: null,
    agentId: 'claude',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    rrule: 'FREQ=DAILY',
    dtstart,
    timezone: 'UTC',
    timezoneExplicit: true,
    enabled: false,
    nextRunAt: dtstart + DAY,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: dtstart,
    updatedAt: dtstart
  }

  // Paused automations never advance nextRunAt, so a resume kept a past slot and the next tick ran it.
  it('resumes a paused recurring automation at its next future occurrence', () => {
    const resumeAt = dtstart + 2 * DAY + 60 * 60 * 1000

    const { nextRunAt } = updatedAutomationSchedule(paused, { enabled: true }, 'desktop', resumeAt)

    expect(nextRunAt).toBe(dtstart + 3 * DAY)
  })

  // Older parsers compare uppercase keywords, so a lowercase rule stored as typed reads as invalid there.
  it('returns zero spread when the automation opted out, and the default otherwise', () => {
    let sawSpread = false
    for (let index = 0; index < 50; index += 1) {
      const base = { ...paused, id: `auto-${index}`, rrule: 'FREQ=HOURLY;BYMINUTE=0' }
      if (getAutomationScheduleSpreadMs(base, 'desktop', dtstart) > 0) {
        sawSpread = true
      }
      expect(
        getAutomationScheduleSpreadMs({ ...base, skipScheduleSpread: true }, 'desktop', dtstart)
      ).toBe(0)
    }
    expect(sawSpread).toBe(true)
  })

  // Why: an omitted flag keeps the named zone, but an explicit clear must apply its zone with it.
  it('keeps a named zone on an omitted flag and applies the zone on an explicit clear', () => {
    expect(updatedAutomationSchedule(paused, { timezone: 'Asia/Tokyo' }, 'desktop').timezone).toBe(
      'UTC'
    )
    expect(
      updatedAutomationSchedule(
        paused,
        { timezone: 'Asia/Tokyo', timezoneExplicit: false },
        'desktop'
      ).timezone
    ).toBe('Asia/Tokyo')
  })

  it('stores an edited RRULE uppercase', () => {
    const { rrule } = updatedAutomationSchedule(
      paused,
      { rrule: 'freq=weekly;byday=mo,fr;byhour=9;byminute=0' },
      'desktop'
    )

    expect(rrule).toBe('FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=0')
  })
})

describe('skipScheduleSpread persistence', () => {
  const dtstart = Date.UTC(2026, 5, 1, 9)
  const operations = () => {
    const state = getDefaultPersistedState('/home/test')
    const repo: Repo = {
      id: 'r1',
      path: '/repo',
      displayName: 'test',
      badgeColor: '#fff',
      addedAt: 1
    }
    state.repos = [repo]
    return { state, storageAuthority: 'desktop' as const, flush: () => {}, recordCreated: () => {} }
  }

  const createSkipped = () => {
    const ops = operations()
    const automation = createAutomation(ops, {
      name: 'Hourly',
      prompt: 'Run.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      timezoneExplicit: true,
      rrule: 'FREQ=HOURLY;BYMINUTE=0',
      dtstart,
      skipScheduleSpread: true
    })
    return { ops, automation }
  }

  it('keeps the opt-out on create and defaults absent on create without it', () => {
    const { automation } = createSkipped()
    expect(automation.skipScheduleSpread).toBe(true)
    expect(getAutomationScheduleSpreadMs(automation, 'desktop', dtstart)).toBe(0)

    const plain = createAutomation(operations(), {
      name: 'Hourly',
      prompt: 'Run.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      rrule: 'FREQ=HOURLY;BYMINUTE=0',
      dtstart
    })
    expect(plain).not.toHaveProperty('skipScheduleSpread')
  })

  it('applies the opt-out and its removal on update', () => {
    const { ops, automation } = createSkipped()
    expect(
      updateAutomation(ops, automation.id, { skipScheduleSpread: false }).skipScheduleSpread
    ).toBe(false)
    expect(
      updateAutomation(ops, automation.id, { skipScheduleSpread: true }).skipScheduleSpread
    ).toBe(true)
  })
})
