import type * as Fs from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslHostAutomationDue } from './wsl-host-automation-wake'

const diskFull = vi.hoisted(() => ({ on: false }))

// A full disk lets part of the bytes land, then fails the write.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      const [file, data, options] = args
      if (diskFull.on && typeof data === 'string' && data.includes('FREQ=DAILY')) {
        actual.writeFileSync(file, data.slice(0, 12), options)
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      }
      actual.writeFileSync(...args)
    }
  }
})

import {
  readWslHostAutomationWakes,
  writeWslHostAutomationWakes
} from './wsl-host-automation-wake-store'

const FILE_NAME = 'wsl-host-automation-wakes.json'

describe('WSL host automation wake store', () => {
  const dirs: string[] = []

  afterEach(() => {
    diskFull.on = false
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps every learned wake time when a save fails partway', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-wsl-wake-'))
    dirs.push(dir)
    const previous: Record<string, WslHostAutomationDue> = {
      'env-one': {
        nextRunAt: 1_700_000_000_000,
        wakeUntil: 1_700_000_900_000,
        schedules: [{ rrule: 'FREQ=DAILY', dtstart: 1_600_000_000_000, missedRunGraceMinutes: 15 }],
        lastSeenReadyAt: 1_699_999_000_000
      },
      'env-two': {
        nextRunAt: 1_700_000_500_000,
        wakeUntil: 1_700_001_400_000,
        schedules: [{ rrule: 'FREQ=DAILY', dtstart: 1_600_000_500_000, missedRunGraceMinutes: 5 }],
        lastSeenReadyAt: 1_699_999_500_000
      }
    }
    writeWslHostAutomationWakes(dir, previous)
    diskFull.on = true

    expect(() =>
      writeWslHostAutomationWakes(dir, {
        ...previous,
        'env-one': { ...previous['env-one'], nextRunAt: 1_700_100_000_000 }
      })
    ).toThrow('no space left on device')

    diskFull.on = false
    expect(readWslHostAutomationWakes(dir)).toEqual(previous)
    expect(readdirSync(dir)).toEqual([FILE_NAME])
    expect(JSON.parse(readFileSync(join(dir, FILE_NAME), 'utf-8'))).toEqual(previous)
  })
})
