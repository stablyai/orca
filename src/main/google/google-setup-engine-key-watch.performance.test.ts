// Perf contract for STA-32220 (#76654): cold orcad install of the Google setup engine watch must
// do 0 synchronous runs-file reads, defer saved-run loading off the install call (and skip disk I/O
// entirely when the host has no bots), check whether a run awaits a key before resolving its bot,
// and use indexed bot lookup so active-run restoration scales O(runs + bots), not O(runs × bots).
import fs, { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installGoogleSetupHostWatch only reads runtime.parts.bots.records.list() during install and active-run restoration.
  return { parts: { bots: { records: { list } } } } as unknown as OrcaRuntimeService
}

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'orca-google-watch-perf-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const userData = join(root, 'userData')
  const downloads = join(root, 'Downloads')
  fs.mkdirSync(userData, { recursive: true })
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

function makeBot(index: number, onIdRead?: () => void): Bot {
  const id = `bot-${index}`
  const bot: Bot = {
    ...newBotRecord({ name: `Bot ${index}` }, 1),
    id,
    folder: `/tmp/bot-${index}`,
    folderWorkspaceId: `folder-${index}`
  }
  if (onIdRead) {
    Object.defineProperty(bot, 'id', {
      enumerable: true,
      get: () => {
        onIdRead()
        return id
      }
    })
  }
  return bot
}

function makeRun(
  index: number,
  state: GoogleSetupRun['state'],
  extra: Partial<GoogleSetupRun> = {}
): GoogleSetupRun {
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
    revision: 1,
    ...extra
  }
}

async function freshInstallGoogleSetupHostWatch() {
  vi.resetModules()
  const { initDataPath } = await import('../persistence/loading-store/user-data-path')
  initDataPath()
  const { markImmutableBotSnapshot } = await import('#shared/bots/core/bot-lookup-index')
  const { installGoogleSetupHostWatch } = await import('./google-setup-host-watch')
  return { installGoogleSetupHostWatch, markImmutableBotSnapshot }
}

describe('STA-32220: Google setup engine watch startup I/O and bot lookup', () => {
  it('does zero filesystem reads when installing on a cold host with no bots', async () => {
    const env = makeTempEnv()
    writeFileSync(env.runsFile, JSON.stringify({ runs: { 'bot-0': makeRun(0, 'done') } }))
    const { installGoogleSetupHostWatch: install, markImmutableBotSnapshot } =
      await freshInstallGoogleSetupHostWatch()
    const runtime = fakeRuntime(() => markImmutableBotSnapshot([]))

    const io = countIo()
    cleanups.push(() => io.restore())
    const syncSpy = vi.spyOn(fs, 'readFileSync')
    cleanups.push(() => syncSpy.mockRestore())

    const before = io.read()
    const stop = install(runtime, {
      getWorktreeIdForTab: () => undefined,
      engineDownloadsDir: () => env.downloads
    })
    cleanups.push(stop)
    await io.settled()

    expect(syncSpy).not.toHaveBeenCalled()
    expect(io.delta(before)).toEqual({ fs: 0, rpc: 0, sql: 0 })
  })

  it('does zero sync reads and zero bot scans for done and cancelled runs across N and 10N', async () => {
    const io = countIo()
    cleanups.push(() => io.restore())
    const syncSpy = vi.spyOn(fs, 'readFileSync')
    cleanups.push(() => syncSpy.mockRestore())

    await expectIoAtScale(
      async (size) => {
        const env = makeTempEnv()
        const { installGoogleSetupHostWatch: install, markImmutableBotSnapshot } =
          await freshInstallGoogleSetupHostWatch()
        let botIdReads = 0
        const bots = markImmutableBotSnapshot(
          Array.from({ length: size }, (_, i) => makeBot(i, () => (botIdReads += 1)))
        )
        const runs = Object.fromEntries(
          Array.from({ length: size }, (_, i) => [
            `bot-${i}`,
            makeRun(i, i % 2 === 0 ? 'done' : 'cancelled')
          ])
        )
        writeFileSync(env.runsFile, JSON.stringify({ runs }))
        let botsListCalls = 0
        let pageLookups = 0
        const runtime = fakeRuntime(() => {
          botsListCalls += 1
          return bots
        })
        return {
          env,
          install,
          runtime,
          getCounts: () => ({ botIdReads, botsListCalls, pageLookups }),
          bumpPage: () => {
            pageLookups += 1
            return undefined
          },
          stop: () => {}
        }
      },
      async (state) => {
        syncSpy.mockClear()
        state.stop = state.install(state.runtime, {
          getWorktreeIdForTab: () => state.bumpPage(),
          engineDownloadsDir: () => state.env.downloads
        })
        // Install itself must never call readFileSync.
        expect(syncSpy).toHaveBeenCalledTimes(0)
        await io.settled()
        expect(syncSpy).toHaveBeenCalledTimes(0)
        // Done/cancelled runs skip both workspaceOfPage and bot lookup; only the 1 has-bots check runs.
        expect(state.getCounts()).toEqual({ botIdReads: 0, botsListCalls: 1, pageLookups: 0 })
      },
      {
        n: 10,
        ceiling: { fs: 1, rpc: 0, sql: 0 },
        io,
        cleanup: (state) => state.stop()
      }
    )
  })

  it('indexes bots once for O(runs + bots) active-run restoration at N and 10N', async () => {
    const io = countIo()
    cleanups.push(() => io.restore())
    const syncSpy = vi.spyOn(fs, 'readFileSync')
    cleanups.push(() => syncSpy.mockRestore())

    for (const size of [10, 100]) {
      const env = makeTempEnv()
      const { installGoogleSetupHostWatch: install, markImmutableBotSnapshot } =
        await freshInstallGoogleSetupHostWatch()
      let botIdReads = 0
      const bots = markImmutableBotSnapshot(
        Array.from({ length: size }, (_, i) => makeBot(i, () => (botIdReads += 1)))
      )
      const runs = Object.fromEntries(
        Array.from({ length: size }, (_, i) => [`bot-${i}`, makeRun(i, 'running')])
      )
      writeFileSync(env.runsFile, JSON.stringify({ runs }))
      const runtime = fakeRuntime(() => bots)

      syncSpy.mockClear()
      const stop = install(runtime, {
        getWorktreeIdForTab: (pageId) => {
          const idx = pageId.replace('page-', '')
          return folderWorkspaceKey(`folder-${idx}`)
        },
        engineDownloadsDir: () => env.downloads
      })
      try {
        expect(syncSpy).toHaveBeenCalledTimes(0)
        await io.settled()
        expect(syncSpy).toHaveBeenCalledTimes(0)
        // Indexed lookup visits each bot once while building the snapshot index (<= 2 reads/bot),
        // rather than N*(N+1)/2 reads (55 at N=10, 5,050 at N=100) from bots.list().find(...) per run.
        expect(botIdReads, `at size ${size}`).toBeGreaterThan(0)
        expect(botIdReads, `at size ${size}`).toBeLessThanOrEqual(size * 2)
        await expect.poll(() => fs.existsSync(env.downloads)).toBe(true)
      } finally {
        stop()
      }
    }
  })
})
