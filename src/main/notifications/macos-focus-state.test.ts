import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isAppSilencedByMacosFocus, type MacosFocusStorePaths } from './macos-focus-state'

const ORCA = 'com.stablyai.orca'
const WORK = 'com.apple.focus.work'
const PERSONAL = 'com.apple.focus.personal'

type ModeFixture = {
  listType: number
  intelligentManagement?: number
  allowed?: Record<string, number>
  silenced?: string[]
}

// Shapes mirror what donotdisturbd writes to ~/Library/DoNotDisturb/DB.
function writeStore(
  paths: MacosFocusStorePaths,
  activeModeIds: string[],
  modes: Record<string, ModeFixture>
): void {
  const records = activeModeIds.map((modeId) => ({
    assertionSource: { assertionClientIdentifier: 'com.apple.focus.activity-manager' },
    assertionDetails: { assertionDetailsModeIdentifier: modeId }
  }))
  const entries = Object.entries(modes)
  writeFileSync(
    paths.assertions,
    JSON.stringify({ data: [{ storeAssertionRecords: records, storeInvalidationRecords: [] }] })
  )
  writeFileSync(
    paths.modeConfigurations,
    JSON.stringify({
      data: [
        {
          modeConfigurations: Object.fromEntries(
            entries.map(([id, mode]) => [
              id,
              {
                configuration: {
                  allowIntelligentManagement: mode.intelligentManagement,
                  applicationConfigurationType: mode.listType,
                  suppressionType: 2
                }
              }
            ])
          )
        }
      ]
    })
  )
  writeFileSync(
    paths.secureModeConfigurations,
    JSON.stringify({
      data: [
        {
          secureModeConfigurations: Object.fromEntries(
            entries.map(([id, mode]) => [
              id,
              {
                secureConfiguration: {
                  allowedApplications: Object.fromEntries(
                    Object.entries(mode.allowed ?? {}).map(([bundleId, urgency]) => [
                      bundleId,
                      { minimumBreakthroughUrgency: urgency, allowedThreads: [], deniedThreads: [] }
                    ])
                  ),
                  silencedApplications: (mode.silenced ?? []).map((bundleID) => ({
                    bundleID,
                    platform: 2
                  }))
                }
              }
            ])
          )
        }
      ]
    })
  )
}

// Writes the assertion store directly so tests can control the record fields donotdisturbd
// leaves behind: per-record start timestamps and the store-wide invalidation requests.
function writeAssertionsStore(
  assertionsPath: string,
  store: {
    storeAssertionRecords?: unknown[]
    storeInvalidationRequestRecords?: unknown[]
  }
): void {
  writeFileSync(
    assertionsPath,
    JSON.stringify({
      data: [
        {
          storeAssertionRecords: store.storeAssertionRecords ?? [],
          storeInvalidationRecords: [],
          storeInvalidationRequestRecords: store.storeInvalidationRequestRecords ?? []
        }
      ]
    })
  )
}

const assertionRecord = (modeId: string, start?: number): unknown => ({
  ...(start === undefined ? {} : { assertionStartDateTimestamp: start }),
  assertionDetails: { assertionDetailsModeIdentifier: modeId }
})

const anyInvalidationRequest = (at: number): unknown => ({
  invalidationRequestPredicate: { invalidationPredicateType: 'any' },
  invalidationRequestDateTimestamp: at
})

describe('isAppSilencedByMacosFocus', () => {
  let dir: string
  let paths: MacosFocusStorePaths

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-focus-'))
    paths = {
      assertions: join(dir, 'Assertions.json'),
      modeConfigurations: join(dir, 'ModeConfigurations.json'),
      secureModeConfigurations: join(dir, 'ModeConfigurationsSecure.json')
    }
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const silenced = (): Promise<boolean> => isAppSilencedByMacosFocus(ORCA, paths, 'darwin')

  it('does not silence when no Focus is live or the assertion store is unreadable', async () => {
    await expect(silenced()).resolves.toBe(false)
    writeFileSync(paths.assertions, '{not json')
    await expect(silenced()).resolves.toBe(false)
    writeStore(paths, [], { [WORK]: { listType: 0 } })
    await expect(silenced()).resolves.toBe(false)
  })

  it.each([
    ['allows Orca for all notifications', { listType: 0, allowed: { [ORCA]: 2 } }, false],
    ['allows Orca for time-sensitive only', { listType: 0, allowed: { [ORCA]: 1 } }, true],
    ['allows only other apps', { listType: 0, allowed: { 'com.example.chat': 2 } }, true],
    ['silences only other apps', { listType: 1, silenced: ['com.example.chat'] }, false],
    ['silences Orca', { listType: 1, silenced: ['com.example.chat', ORCA] }, true],
    ['silences other apps, intelligent off', { listType: 1, intelligentManagement: 1 }, false],
    ['silences other apps, intelligent on', { listType: 1, intelligentManagement: 2 }, true],
    [
      'allows Orca, intelligent on',
      { listType: 0, intelligentManagement: 2, allowed: { [ORCA]: 2 } },
      false
    ],
    ['has an unknown list type', { listType: 2, allowed: { [ORCA]: 2 } }, true]
  ])('when the live Focus %s, silenced is %s', async (_label, mode, expected) => {
    writeStore(paths, [WORK], { [WORK]: mode })
    await expect(silenced()).resolves.toBe(expected)
  })

  it('silences unless every live Focus allows Orca', async () => {
    const allowsOrca = { listType: 0, allowed: { [ORCA]: 2 } }
    writeStore(paths, [WORK, PERSONAL], { [WORK]: allowsOrca, [PERSONAL]: allowsOrca })
    await expect(silenced()).resolves.toBe(false)
    writeStore(paths, [WORK, PERSONAL], { [WORK]: allowsOrca, [PERSONAL]: { listType: 0 } })
    await expect(silenced()).resolves.toBe(true)
    writeStore(paths, [WORK, PERSONAL], { [WORK]: allowsOrca })
    await expect(silenced()).resolves.toBe(true)
  })

  it('keeps silencing a silence-list Focus whose entries are unrecognized', async () => {
    writeStore(paths, [WORK], { [WORK]: { listType: 1 } })
    const secure = {
      data: [
        {
          secureModeConfigurations: {
            [WORK]: { secureConfiguration: { silencedApplications: [{}] } }
          }
        }
      ]
    }
    writeFileSync(paths.secureModeConfigurations, JSON.stringify(secure))
    await expect(silenced()).resolves.toBe(true)
  })

  it('keeps silencing a live Focus whose app lists cannot be read', async () => {
    writeStore(paths, [WORK], { [WORK]: { listType: 0, allowed: { [ORCA]: 2 } } })
    writeFileSync(paths.secureModeConfigurations, '{not json')
    await expect(silenced()).resolves.toBe(true)
    writeStore(paths, [WORK], { [WORK]: { listType: 0, allowed: { [ORCA]: 2 } } })
    rmSync(paths.modeConfigurations)
    await expect(silenced()).resolves.toBe(true)
  })

  it('ignores assertion records ended by a later focus-off invalidation request', async () => {
    writeStore(paths, [], { [WORK]: { listType: 0, allowed: { 'com.example.chat': 2 } } })
    writeAssertionsStore(paths.assertions, {
      storeAssertionRecords: [assertionRecord(WORK, 100)],
      storeInvalidationRequestRecords: [anyInvalidationRequest(200)]
    })
    await expect(silenced()).resolves.toBe(false)
  })

  it('keeps an assertion created at the same moment a Focus replaces another', async () => {
    writeStore(paths, [], { [WORK]: { listType: 1, silenced: ['com.example.chat'] } })
    writeAssertionsStore(paths.assertions, {
      storeAssertionRecords: [assertionRecord(WORK, 200)],
      storeInvalidationRequestRecords: [anyInvalidationRequest(200)]
    })
    await expect(silenced()).resolves.toBe(false)
    writeStore(paths, [], { [WORK]: { listType: 1, silenced: [ORCA] } })
    writeAssertionsStore(paths.assertions, {
      storeAssertionRecords: [assertionRecord(WORK, 200)],
      storeInvalidationRequestRecords: [anyInvalidationRequest(200)]
    })
    await expect(silenced()).resolves.toBe(true)
  })

  it('treats an assertion without a start timestamp as still live', async () => {
    writeStore(paths, [], { [WORK]: { listType: 1, silenced: [ORCA] } })
    writeAssertionsStore(paths.assertions, {
      storeAssertionRecords: [assertionRecord(WORK)],
      storeInvalidationRequestRecords: [anyInvalidationRequest(200)]
    })
    await expect(silenced()).resolves.toBe(true)
  })

  it('never silences off macOS', async () => {
    writeStore(paths, [WORK], { [WORK]: { listType: 0 } })
    await expect(isAppSilencedByMacosFocus(ORCA, paths, 'linux')).resolves.toBe(false)
  })
})
