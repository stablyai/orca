// Perf contract for STA-32222, STA-32814 (#76711), and STA-32812 (#77814): remote agent-browser
// replies with page content and no fresh URL must never block the event loop with readFileSync on
// cold hosts, must not list or rescan saved inactive Google setup runs when no run is active, must
// only inspect active runs (O(active), not O(saved)) while a run is active, and must throttle
// retries on persistently unreadable setup files to O(1) reads per cooldown window before recovering.
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { newBotRecord } from '../bots/create/bot-new-record'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

// Bun snapshots named imports, so route them through the same objects countIo instruments.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof fs }>()
  return new Proxy(actual, {
    get: (exports, key) => (key === 'default' ? exports.default : Reflect.get(exports.default, key))
  })
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof fsPromises }>()
  return new Proxy(actual, {
    get: (exports, key) => (key === 'default' ? exports.default : Reflect.get(exports.default, key))
  })
})

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

function fakeRuntime(list: () => Bot[]): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installGoogleSetupHostWatch only reads runtime.parts.bots.records.list().
  return { parts: { bots: { records: { list } } } } as unknown as OrcaRuntimeService
}

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'orca-google-withheld-perf-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const userData = join(root, 'userData')
  const downloads = join(root, 'Downloads')
  mkdirSync(userData, { recursive: true })
  setAppEnvironment({
    getPath: (name) => (name === 'userData' ? userData : name === 'downloads' ? downloads : root),
    getAppPath: () => root,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  return { root, userData, downloads, runsFile: join(userData, 'orca-google-setup-runs.json') }
}

function makeBot(index: number): Bot {
  return {
    ...newBotRecord({ name: `Bot ${index}` }, 1),
    id: `bot-${index}`,
    folder: `/tmp/bot-${index}`,
    folderWorkspaceId: `folder-${index}`
  }
}

function makeRun(index: number, state: GoogleSetupRun['state']): GoogleSetupRun {
  return {
    id: `run-${index}`,
    botId: `bot-${index}`,
    state,
    mode: 'do-it-for-me',
    browserPageId: `page-${index}`,
    steps: { client: { status: state === 'running' ? 'active' : 'done', at: 1 } },
    answers: {},
    startedAt: 1,
    updatedAt: 1,
    revision: 1
  }
}

function countStateReads(runs: readonly GoogleSetupRun[]): () => number {
  let reads = 0
  for (const run of runs) {
    const value = run.state
    Object.defineProperty(run, 'state', {
      enumerable: true,
      configurable: true,
      get: () => {
        reads += 1
        return value
      }
    })
  }
  return () => reads
}

async function freshModules() {
  vi.resetModules()
  const { initDataPath } = await import('../persistence/loading-store/user-data-path')
  initDataPath()
  const { markImmutableBotSnapshot } = await import('#shared/bots/core/bot-lookup-index')
  const { googleSetupRuns } = await import('./google-setup-runs')
  const { installGoogleSetupHostWatch } = await import('./google-setup-host-watch')
  const { stripWithheldActionEffectsPage } =
    await import('../browser/agent-browser/agent-browser-withheld-page-text')
  return {
    markImmutableBotSnapshot,
    googleSetupRuns,
    installGoogleSetupHostWatch,
    stripWithheldActionEffectsPage
  }
}

describe('STA-32222: remote browser action page-text withholding skips inactive setup runs', () => {
  it('does zero full-list calls and zero inactive-run scans across N and 10N saved inactive runs', async () => {
    const ACTIONS = 50
    const fx = { ok: true, effects: { settled: true, page: 'clicked button' } }

    for (const savedCount of [10, 100]) {
      const env = makeTempEnv()
      const savedRuns = Object.fromEntries(
        Array.from({ length: savedCount }, (_, i) => [`bot-${i}`, makeRun(i, 'done')])
      )
      writeFileSync(env.runsFile, JSON.stringify({ runs: savedRuns }))

      const {
        markImmutableBotSnapshot,
        googleSetupRuns,
        installGoogleSetupHostWatch,
        stripWithheldActionEffectsPage
      } = await freshModules()
      const bots = markImmutableBotSnapshot(
        Array.from({ length: savedCount }, (_, i) => makeBot(i))
      )
      const runs = googleSetupRuns()
      await runs.load()

      let tabWorkspaceLookups = 0
      const stop = installGoogleSetupHostWatch(
        fakeRuntime(() => bots),
        {
          getWorktreeIdForTab: () => {
            tabWorkspaceLookups += 1
            return undefined
          },
          engineDownloadsDir: () => env.downloads
        }
      )
      cleanups.push(stop)

      const inactiveStateReads = countStateReads(runs.list('saved'))
      const listSpy = vi.spyOn(runs, 'list')
      for (let i = 0; i < ACTIONS; i++) {
        expect(
          await stripWithheldActionEffectsPage(fx, {
            browserPageId: 'page-other',
            workspaceId: 'wt-1'
          })
        ).toBe(fx)
      }

      expect(listSpy).toHaveBeenCalledTimes(0)
      expect(inactiveStateReads()).toBe(0)
      expect(tabWorkspaceLookups).toBe(0)
      stop()
    }
  })

  it('scans zero inactive runs at N and 10N while still withholding active setup tabs', async () => {
    const ACTIONS = 20
    const fx = { ok: true, effects: { settled: true, page: 'GOCSPX-secret' } }

    for (const savedCount of [10, 100]) {
      const env = makeTempEnv()
      const savedRuns = Object.fromEntries(
        Array.from({ length: savedCount }, (_, i) => [
          `bot-${i}`,
          makeRun(i, i === 0 ? 'running' : 'done')
        ])
      )
      writeFileSync(env.runsFile, JSON.stringify({ runs: savedRuns }))

      const {
        markImmutableBotSnapshot,
        googleSetupRuns,
        installGoogleSetupHostWatch,
        stripWithheldActionEffectsPage
      } = await freshModules()
      const bots = markImmutableBotSnapshot(
        Array.from({ length: savedCount }, (_, i) => makeBot(i))
      )
      const runs = googleSetupRuns()
      await runs.load()

      const stop = installGoogleSetupHostWatch(
        fakeRuntime(() => bots),
        {
          getWorktreeIdForTab: () => undefined,
          engineDownloadsDir: () => env.downloads
        }
      )
      cleanups.push(stop)

      const inactiveStateReads = countStateReads(
        runs.list('saved').filter((run) => run.state !== 'running')
      )
      const listSpy = vi.spyOn(runs, 'list')
      const activeFirst = runs.listActive('with-pending')
      expect(activeFirst).toHaveLength(1)

      // Control: active setup tab is withheld.
      expect(await stripWithheldActionEffectsPage(fx, { browserPageId: 'page-0' })).toEqual({
        ok: true,
        effects: { settled: true }
      })

      for (let i = 0; i < ACTIONS; i++) {
        expect(
          await stripWithheldActionEffectsPage(fx, {
            browserPageId: 'page-other',
            workspaceId: 'wt-1'
          })
        ).toBe(fx)
      }
      expect(listSpy).toHaveBeenCalledTimes(0)
      expect(inactiveStateReads()).toBe(0)
      expect(runs.listActive('with-pending')).toBe(activeFirst)
      stop()
    }
  })
})

describe('STA-32814: cold host first remote browser action avoids synchronous setup file read', () => {
  it('loads asynchronously once with zero readFileSync calls on a cold no-bot host', async () => {
    const fx = { ok: true, effects: { settled: true, page: 'clicked button' } }
    const io = countIo()
    cleanups.push(() => io.restore())
    const syncSpy = vi.spyOn(fs, 'readFileSync')
    cleanups.push(() => syncSpy.mockRestore())

    for (const scenario of ['missing', 'saved-active'] as const) {
      const env = makeTempEnv()
      if (scenario === 'saved-active') {
        writeFileSync(env.runsFile, JSON.stringify({ runs: { 'bot-0': makeRun(0, 'running') } }))
      }
      const {
        markImmutableBotSnapshot,
        installGoogleSetupHostWatch,
        stripWithheldActionEffectsPage
      } = await freshModules()

      const stop = installGoogleSetupHostWatch(
        fakeRuntime(() => markImmutableBotSnapshot([])),
        {
          getWorktreeIdForTab: () => undefined,
          engineDownloadsDir: () => env.downloads
        }
      )
      try {
        syncSpy.mockClear()
        const beforeFirst = io.read()
        const first = await stripWithheldActionEffectsPage(fx, {
          browserPageId: 'page-0',
          workspaceId: 'wt-1'
        })
        await io.settled()
        expect(syncSpy, `scenario=${scenario}`).toHaveBeenCalledTimes(0)
        expect(io.delta(beforeFirst), `scenario=${scenario}`).toEqual({ fs: 1, rpc: 0, sql: 0 })
        expect(first).toEqual(
          scenario === 'saved-active' ? { ok: true, effects: { settled: true } } : fx
        )

        const beforeSecond = io.read()
        const second = await stripWithheldActionEffectsPage(fx, {
          browserPageId: 'page-other',
          workspaceId: 'wt-1'
        })
        await io.settled()
        expect(second).toBe(fx)
        expect(syncSpy, `scenario=${scenario} after warmup`).toHaveBeenCalledTimes(0)
        expect(io.delta(beforeSecond), `scenario=${scenario} after warmup`).toEqual({
          fs: 0,
          rpc: 0,
          sql: 0
        })
      } finally {
        stop()
      }
    }
  })
})

describe('STA-32812: unreadable setup file retries are throttled and recover after cooldown', () => {
  it('bounds failed reads to 1 across N and 10N actions under persistent EISDIR and recovers after cooldown', async () => {
    const fx = { ok: true, effects: { settled: true, page: 'clicked button' } }
    const stripped = { ok: true, effects: { settled: true } }
    const io = countIo()
    cleanups.push(() => io.restore())
    const syncSpy = vi.spyOn(fs, 'readFileSync')
    cleanups.push(() => syncSpy.mockRestore())
    let fakeNow = 100_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow)
    cleanups.push(() => nowSpy.mockRestore())

    await expectIoAtScale(
      async () => {
        const env = makeTempEnv()
        mkdirSync(env.runsFile)
        const {
          markImmutableBotSnapshot,
          installGoogleSetupHostWatch,
          stripWithheldActionEffectsPage
        } = await freshModules()
        const stop = installGoogleSetupHostWatch(
          fakeRuntime(() => markImmutableBotSnapshot([])),
          {
            getWorktreeIdForTab: () => undefined,
            engineDownloadsDir: () => env.downloads
          }
        )
        syncSpy.mockClear()
        return { env, stop, stripWithheldActionEffectsPage }
      },
      async ({ stripWithheldActionEffectsPage }, actionCount) => {
        for (let i = 0; i < actionCount; i++) {
          fakeNow += 20
          expect(
            await stripWithheldActionEffectsPage(fx, {
              browserPageId: 'page-0',
              workspaceId: 'wt-1'
            }),
            `actions=${actionCount}`
          ).toEqual(stripped)
        }
        await io.settled()
        expect(syncSpy, `actions=${actionCount}`).toHaveBeenCalledTimes(0)
      },
      {
        n: 10,
        ceiling: { fs: 1, rpc: 0, sql: 0 },
        io,
        cleanup: async ({ env, stop, stripWithheldActionEffectsPage }) => {
          try {
            // Clear the unreadable blocker and advance past the 5 s retry cooldown: recovers in 1 read.
            rmSync(env.runsFile, { recursive: true, force: true })
            fakeNow += 5_000
            const beforeRecover = io.read()
            expect(
              await stripWithheldActionEffectsPage(fx, {
                browserPageId: 'page-0',
                workspaceId: 'wt-1'
              })
            ).toBe(fx)
            await io.settled()
            expect(syncSpy).toHaveBeenCalledTimes(0)
            expect(io.delta(beforeRecover)).toEqual({ fs: 1, rpc: 0, sql: 0 })

            // Steady state after recovery does 0 filesystem reads.
            const beforeSteady = io.read()
            expect(
              await stripWithheldActionEffectsPage(fx, {
                browserPageId: 'page-0',
                workspaceId: 'wt-1'
              })
            ).toBe(fx)
            await io.settled()
            expect(io.delta(beforeSteady)).toEqual({ fs: 0, rpc: 0, sql: 0 })
          } finally {
            stop()
          }
        }
      }
    )
  })
})
