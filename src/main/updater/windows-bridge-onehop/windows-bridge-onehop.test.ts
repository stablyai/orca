import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { NsisUpdater, type UpdateInfo } from 'electron-updater'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareWindowsUpdateRelaunch } from '../lifecycle/windows-administrator-update'
import { runWindowsBridgeOneHop } from './runner'
import {
  evaluateOneHopEligibility,
  oneHopStateFilePath,
  readOneHopState,
  validateOneHopUpdateInfo,
  writeOneHopState,
  type OneHopEligibilityInput
} from './trigger'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-onehop-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function makeEligibilityInput(
  overrides: Partial<OneHopEligibilityInput> = {}
): OneHopEligibilityInput {
  return {
    isOrcadSidecar: false,
    currentVersion: '1.4.307',
    originVersion: '1.4.306',
    automaticUpdateMode: 'notify',
    persistedState: null,
    ...overrides
  }
}

function makeUpdateInfo(version: string): UpdateInfo {
  return {
    version,
    files: [{ url: `Orca-${version}-x64.exe`, sha512: 'abc', size: 1000 }],
    path: `Orca-${version}-x64.exe`,
    sha512: 'abc',
    releaseDate: '2026-12-12T00:00:00.000Z'
  }
}

describe('evaluateOneHopEligibility', () => {
  it('triggers only on first launch after updating from < 1.4.307 and enforces policies', () => {
    expect(evaluateOneHopEligibility(makeEligibilityInput())).toEqual({
      eligible: true,
      fromVersion: '1.4.306',
      priorAttempts: 0
    })

    const cases: [Partial<OneHopEligibilityInput>, string][] = [
      [{ isOrcadSidecar: true }, 'non-desktop'],
      [{ currentVersion: '1.4.307-hourly.202612121200' }, 'dev-channel-build'],
      [{ currentVersion: '1.4.307-perf.1' }, 'dev-channel-build'],
      [{ currentVersion: '1.4.306', originVersion: '1.4.305' }, 'below-bridge-floor'],
      [{ originVersion: null }, 'no-origin'],
      [{ originVersion: '1.4.307', currentVersion: '1.4.308' }, 'origin-at-or-above-floor'],
      [
        { originVersion: '1.4.306', currentVersion: '1.4.307', automaticUpdateMode: 'off' },
        'updates-disabled'
      ],
      [{ teamPolicy: { orgIds: ['org-1'], disableUpdates: true } }, 'team-updates-disabled'],
      [{ persistedState: { bridgeVersion: '1.4.307', attempts: 1 } }, 'loop-guard']
    ]
    for (const [override, reason] of cases) {
      expect(evaluateOneHopEligibility(makeEligibilityInput(override))).toEqual({
        eligible: false,
        reason
      })
    }

    // Team forceUpdates overrides local automaticUpdateMode=off; prior attempt on another bridge version resets.
    expect(
      evaluateOneHopEligibility(
        makeEligibilityInput({
          automaticUpdateMode: 'off',
          teamPolicy: { orgIds: ['org-1'], forceUpdates: true },
          persistedState: { bridgeVersion: '1.4.307', attempts: 1 },
          currentVersion: '1.4.308'
        })
      )
    ).toEqual({ eligible: true, fromVersion: '1.4.306', priorAttempts: 0 })
  })
})

describe('one-hop persisted loop guard state', () => {
  it('round-trips atomically and ignores extra fields so strict parsing cannot disarm the guard', async () => {
    const dir = await makeTempDir()
    expect(await readOneHopState(dir)).toBeNull()

    expect(await writeOneHopState(dir, { bridgeVersion: '1.4.307', attempts: 1 })).toBe(true)
    expect(await readOneHopState(dir)).toEqual({ bridgeVersion: '1.4.307', attempts: 1 })

    // Extra legacy/diagnostic fields must not cause the guard to reset.
    await writeFile(
      oneHopStateFilePath(dir),
      JSON.stringify({ bridgeVersion: '1.4.307', attempts: 1, lastOutcome: 'future-field' }),
      'utf8'
    )
    expect(await readOneHopState(dir)).toEqual({ bridgeVersion: '1.4.307', attempts: 1 })

    await writeFile(oneHopStateFilePath(dir), '{broken', 'utf8')
    expect(await readOneHopState(dir)).toBeNull()

    const fileAsDir = join(dir, 'not-a-dir')
    await writeFile(fileAsDir, 'x', 'utf8')
    expect(await writeOneHopState(fileAsDir, { bridgeVersion: '1.4.307', attempts: 1 })).toBe(false)
  })
})

describe('validateOneHopUpdateInfo', () => {
  it('enforces newer version and team approval tags', () => {
    expect(
      validateOneHopUpdateInfo(makeUpdateInfo('1.4.308'), '1.4.307', undefined, ['v1.4.308'])
    ).toBeNull()
    expect(
      validateOneHopUpdateInfo(makeUpdateInfo('1.4.307'), '1.4.307', undefined, ['v1.4.307'])
    ).toBe('not-newer')
    expect(
      validateOneHopUpdateInfo(
        makeUpdateInfo('1.4.308'),
        '1.4.307',
        { orgIds: ['org-1'], updateChannel: 'stable' },
        ['v1.4.309']
      )
    ).toBe('team-policy-disallowed')
  })
})

const readStatus = vi.hoisted(() => vi.fn<() => Promise<boolean | null>>())
vi.mock('../../windows/windows-administrator-status', () => ({
  getWindowsAdministratorStatus: readStatus
}))

it('waits for administrator status even when the bridge download is already cached', async () => {
  for (const answer of [true, false, null]) {
    const status = Promise.withResolvers<boolean | null>()
    readStatus.mockReturnValue(status.promise)
    const commands: string[][] = []
    const noop = (): void => {}
    let beforeQuit = noop
    const updater = Object.assign(Object.create(NsisUpdater.prototype), {
      setFeedURL: noop,
      checkForUpdates: async () => ({
        isUpdateAvailable: true,
        updateInfo: makeUpdateInfo('1.4.308')
      }),
      downloadUpdate: async () => ['setup.exe'],
      downloadedUpdateHelper: { file: 'setup.exe', packageFile: null },
      quitAndInstall: (isSilent: boolean, isForceRunAfter: boolean) => {
        updater.doInstall({ isSilent, isForceRunAfter, isAdminRightsRequired: false })
        beforeQuit()
      },
      spawnLog: async (command: string, args: string[]) => {
        commands.push([command, ...args])
        return true
      }
    })
    const run = runWindowsBridgeOneHop({
      ...makeEligibilityInput(),
      arch: 'x64',
      readState: () => null,
      writeState: () => true,
      prepareProxy: async () => {},
      prepareUpdaterProxy: async () => true,
      resolveFeed: async () => ({
        kind: 'ready',
        url: 'https://example.invalid',
        tags: ['v1.4.308'],
        includePrerelease: false,
        delayedUpdate: null,
        prereleaseFallback: null,
        lastGoodTag: null,
        source: 'newer'
      }),
      loadAutoUpdater: () => {
        void prepareWindowsUpdateRelaunch(updater)
        return updater
      },
      createUpdaterLogger: () => null,
      resolveInstallDirectory: () => undefined,
      createFinishingWindow: () => ({ show: noop, setProgress: noop, closeQuietly: noop }),
      setStartupUpdateInstallInProgress: noop,
      armExitWatchdog: noop,
      disarmExitWatchdog: noop,
      subscribeBeforeQuit: (listener) => {
        beforeQuit = listener
        return noop
      }
    })

    await setImmediate()
    expect(commands).toEqual([])
    status.resolve(answer)
    expect(await run).toEqual({ action: 'installing', targetVersion: '1.4.308' })
    expect(commands).toEqual(
      answer === true
        ? [['setup.exe', '--updated', '--orca-keep-administrator', '--force-run']]
        : [['setup.exe', '--updated', '--force-run']]
    )
  }
})
