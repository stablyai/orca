// Perf contract for STA-32222 (#76711): remote agent-browser replies with page content and no
// fresh URL must not list or rescan saved inactive Google setup runs when no run is active, and
// must only inspect active runs (O(active), not O(saved)) while a run is active.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { newBotRecord } from '../bots/bot-new-record'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

function fakeRuntime(list: () => Bot[]): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installGoogleSetupHostWatch only reads runtime.bots.list().
  return { bots: { list } } as unknown as OrcaRuntimeService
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
  const { markImmutableBotSnapshot } = await import('../../shared/bots/bot-lookup-index')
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
          stripWithheldActionEffectsPage(fx, { browserPageId: 'page-other', workspaceId: 'wt-1' })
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
      expect(stripWithheldActionEffectsPage(fx, { browserPageId: 'page-0' })).toEqual({
        ok: true,
        effects: { settled: true }
      })

      for (let i = 0; i < ACTIONS; i++) {
        expect(
          stripWithheldActionEffectsPage(fx, { browserPageId: 'page-other', workspaceId: 'wt-1' })
        ).toBe(fx)
      }
      expect(listSpy).toHaveBeenCalledTimes(0)
      expect(inactiveStateReads()).toBe(0)
      expect(runs.listActive('with-pending')).toBe(activeFirst)
      stop()
    }
  })
})
