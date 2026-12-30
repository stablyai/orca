import { describe, expect, it } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import { parseArgs } from '../arguments/args'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { ORCHESTRATION_WORKER_COMMAND_SPECS } from '../specs/orchestration-worker-specs'
import { automationJson, formatAutomationShow } from './automation-format'
import { getKeepWorkersOpenFlag } from './automation-handler-flags'

const automationPaths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
const workerPaths = ORCHESTRATION_WORKER_COMMAND_SPECS.map((spec) => spec.path)

function sampleAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Nightly fix',
    prompt: 'Fix lint errors',
    precheck: null,
    agentId: 'codex',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    keepWorkersOpen: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000,
    enabled: true,
    nextRunAt: 1_700_000_000_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

describe('CLI keep-workers-open and no-keep-open flags', () => {
  it('parses --keep-workers-open and --no-keep-workers-open on automations create and edit', () => {
    const createParsed = parseArgs(
      [
        'automations',
        'create',
        '--name',
        'Fix',
        '--trigger',
        'daily',
        '--prompt',
        'Run',
        '--provider',
        'codex',
        '--keep-workers-open'
      ],
      automationPaths,
      AUTOMATION_COMMAND_SPECS
    )
    expect(getKeepWorkersOpenFlag(createParsed.flags)).toBe(true)

    const editParsed = parseArgs(
      ['automations', 'edit', 'auto-1', '--no-keep-workers-open'],
      automationPaths,
      AUTOMATION_COMMAND_SPECS
    )
    expect(getKeepWorkersOpenFlag(editParsed.flags)).toBe(false)

    const omitted = parseArgs(
      ['automations', 'edit', 'auto-1', '--name', 'Renamed'],
      automationPaths,
      AUTOMATION_COMMAND_SPECS
    )
    expect(getKeepWorkersOpenFlag(omitted.flags)).toBeUndefined()
  })

  it('rejects conflicting or valued keep-workers-open flags', () => {
    expect(() =>
      getKeepWorkersOpenFlag(
        new Map<string, string | boolean>([
          ['keep-workers-open', true],
          ['no-keep-workers-open', true]
        ])
      )
    ).toThrow(/Use either --keep-workers-open or --no-keep-workers-open, not both/i)

    expect(() =>
      getKeepWorkersOpenFlag(new Map<string, string | boolean>([['keep-workers-open', 'true']]))
    ).toThrow(/--keep-workers-open does not take a value/i)

    expect(() =>
      getKeepWorkersOpenFlag(new Map<string, string | boolean>([['no-keep-workers-open', 'true']]))
    ).toThrow(/--no-keep-workers-open does not take a value/i)
  })

  it('surfaces keepWorkersOpen in show text and JSON output', () => {
    const kept = sampleAutomation({ keepWorkersOpen: true })
    expect(formatAutomationShow({ automation: kept })).toContain('keepWorkersOpen: true')
    expect(automationJson(kept).keepWorkersOpen).toBe(true)

    const defaultAuto = sampleAutomation({ keepWorkersOpen: false })
    expect(formatAutomationShow({ automation: defaultAuto })).toContain('keepWorkersOpen: false')
    expect(automationJson(defaultAuto).keepWorkersOpen).toBe(false)
  })

  it('parses --no-keep-open as a boolean flag on orchestration worker-start', () => {
    const startSpec = ORCHESTRATION_WORKER_COMMAND_SPECS.find(
      (spec) => spec.path.join(' ') === 'orchestration worker-start'
    )
    expect(startSpec?.allowedFlags).toContain('no-keep-open')
    const parsed = parseArgs(
      [
        'orchestration',
        'worker-start',
        '--spec',
        'Run checks',
        '--agent',
        'codex',
        '--no-keep-open',
        '--from',
        'term_coord'
      ],
      workerPaths,
      ORCHESTRATION_WORKER_COMMAND_SPECS
    )
    expect(parsed.flags.get('no-keep-open')).toBe(true)
    expect(parsed.flags.get('from')).toBe('term_coord')
  })
})
