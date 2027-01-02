import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bundleCoordinationDir,
  macCoordinationRoot,
  parkRecordPath,
  type ServeParkRecord
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import {
  openServeBundlePark,
  readMacBundleIdentitySync,
  resolveRealMacAppBundleSync
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'
import { createSupervisedParkWatch } from './serve-supervised-park-watch'

const tempRoots: string[] = []

function setupBundlePark() {
  const root = mkdtempSync(join(tmpdir(), 'orca-park-watch-'))
  tempRoots.push(root)
  const homeDir = join(root, 'home')
  const macUserDataRoot = macCoordinationRoot(homeDir)
  const bundlePath = join(root, 'Orca.app')
  const execPath = join(bundlePath, 'Contents', 'MacOS', 'Orca')
  mkdirSync(join(bundlePath, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(execPath, '')
  writeFileSync(join(bundlePath, 'Contents', 'Info.plist'), '<plist>v1.0.0</plist>')

  const realBundle = resolveRealMacAppBundleSync(execPath)!
  const coordDir = bundleCoordinationDir(realBundle, macUserDataRoot)
  const baseNow = 1_700_000_000_000
  const writePark = (overrides: Partial<ServeParkRecord>): void => {
    mkdirSync(coordDir, { recursive: true })
    const record: ServeParkRecord = {
      schemaVersion: 1,
      attemptId: 'attempt-1',
      installerPid: process.pid,
      phase: 'park',
      createdAt: baseNow,
      parkDeadlineAt: baseNow + 60_000,
      commitDeadlineAt: null,
      bundleBefore: readMacBundleIdentitySync(realBundle),
      supervisorPids: [],
      ...overrides
    }
    writeFileSync(parkRecordPath(coordDir), JSON.stringify(record))
  }
  const park = openServeBundlePark({
    executable: execPath,
    label: 'com.stablyai.orca.serve',
    platform: 'darwin',
    userDataRoot: macUserDataRoot,
    now: () => baseNow
  })!
  return { park, writePark, baseNow }
}

describe('createSupervisedParkWatch', () => {
  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('holds new launches on blockNewOnly parks without stopping an already-running serve child', async () => {
    const { park, writePark, baseNow } = setupBundlePark()
    let tick!: () => void
    const stop = vi.fn()
    const watch = createSupervisedParkWatch(park, {
      currentChild: () => ({ pid: 9001, stop }),
      setRepeating: (callback) => {
        tick = callback
        return () => {}
      },
      now: () => baseNow
    })
    try {
      writePark({ blockNewOnly: true })
      // Between attempts, a blockNewOnly park prevents spawning a new child.
      expect(watch.idle()).toBe(true)

      // During an active child run, a blockNewOnly park must NOT stop the running child.
      let finishChild!: (code: number) => void
      const runPromise = watch.during(
        () =>
          new Promise<number>((resolve) => {
            finishChild = resolve
          })
      )
      tick()
      expect(stop).not.toHaveBeenCalled()
      finishChild(0)
      expect(await runPromise).toEqual({
        parked: false,
        settled: { status: 'fulfilled', value: 0 }
      })

      // A committed park stops any late-running child even if blockNewOnly was set.
      writePark({
        phase: 'commit',
        blockNewOnly: true,
        commitDeadlineAt: baseNow + 60_000
      })
      const commitPromise = watch.during(
        () =>
          new Promise<number>((resolve) => {
            finishChild = resolve
          })
      )
      tick()
      expect(stop).toHaveBeenCalledTimes(1)
      finishChild(0)
      expect(await commitPromise).toEqual({
        parked: true,
        settled: { status: 'fulfilled', value: 0 }
      })

      // A normal (manual/team) park still stops the running child.
      writePark({ supervisorPids: [process.pid] })
      const manualPromise = watch.during(
        () =>
          new Promise<number>((resolve) => {
            finishChild = resolve
          })
      )
      tick()
      expect(stop).toHaveBeenCalledTimes(2)
      finishChild(0)
      expect(await manualPromise).toEqual({
        parked: true,
        settled: { status: 'fulfilled', value: 0 }
      })
    } finally {
      watch.close()
    }
  })
})
