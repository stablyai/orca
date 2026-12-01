import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import * as actualFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as WorkerChildModule from '../worker-thread-child-process/worker-thread-child-process'

const fsSpies = vi.hoisted(() => ({
  mkdirSync: vi.fn(),
  realpathSync: vi.fn(),
  statSync: vi.fn()
}))

const codexWorkerSpawnSpy = vi.hoisted(() => vi.fn())
const httpFetchSpy = vi.hoisted(() => vi.fn())

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof actualFs>()
  fsSpies.mkdirSync.mockImplementation((...args: Parameters<typeof actual.mkdirSync>) =>
    actual.mkdirSync(...args)
  )
  fsSpies.realpathSync.mockImplementation((...args: Parameters<typeof actual.realpathSync>) =>
    actual.realpathSync(...args)
  )
  fsSpies.statSync.mockImplementation((...args: Parameters<typeof actual.statSync>) =>
    actual.statSync(...args)
  )
  return {
    ...actual,
    mkdirSync: fsSpies.mkdirSync,
    realpathSync: fsSpies.realpathSync,
    statSync: fsSpies.statSync
  }
})

vi.mock('../worker-thread-child-process/worker-thread-child-process', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkerChildModule>()
  return {
    ...actual,
    spawnProcessOnWorkerThread: (...args: Parameters<typeof actual.spawnProcessOnWorkerThread>) =>
      codexWorkerSpawnSpy(...args)
  }
})

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: httpFetchSpy })
}))

import {
  invalidateHiddenProbeCwd,
  recoverHiddenProbeCwd,
  resolveHiddenProbeCwd
} from './hidden-probe-cwd'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { runCodexAppServerSession } from '../codex/app-server/codex-app-server-session'
import { fetchMuseRateLimits } from '../rate-limits/providers/muse/muse-usage-fetcher'
import { fetchCodexRateLimits } from '../rate-limits/providers/codex/codex-fetcher'

const CODEX_INIT_SERVER_SCRIPT = `
let buf = ''
process.stdin.on('end', () => process.exit(0))
process.stdin.on('data', (chunk) => {
  buf += chunk.toString()
  let idx
  while ((idx = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n')
    } else if (msg.method === 'ping') {
      process.stdout.write(JSON.stringify({ id: msg.id, result: { pong: true } }) + '\\n')
    }
  }
})
`

function resetFsSpiesToReal(): void {
  fsSpies.mkdirSync.mockClear()
  fsSpies.realpathSync.mockClear()
  fsSpies.statSync.mockClear()
}

function totalSyncFsCalls(): number {
  return (
    fsSpies.mkdirSync.mock.calls.length +
    fsSpies.realpathSync.mock.calls.length +
    fsSpies.statSync.mock.calls.length
  )
}

describe('hidden-probe-cwd cache and recovery', () => {
  let tempDir: string
  let previousUserDataPath: string | undefined

  beforeEach(() => {
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    tempDir = actualFs.mkdtempSync(join(tmpdir(), 'orca-hidden-probe-cwd-test-'))
    invalidateHiddenProbeCwd()
    resetFsSpiesToReal()
    codexWorkerSpawnSpy.mockReset()
    httpFetchSpy.mockReset()
  })

  afterEach(() => {
    invalidateHiddenProbeCwd()
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    actualFs.rmSync(tempDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('performs zero sync fs calls on subsequent calls for the same root and matches full recompute', () => {
    const root = join(tempDir, 'user-data-a')

    const first = resolveHiddenProbeCwd({ userDataPath: root })
    expect(fsSpies.mkdirSync).toHaveBeenCalledTimes(1)
    expect(fsSpies.realpathSync).toHaveBeenCalledTimes(1)
    expect(fsSpies.statSync).toHaveBeenCalledTimes(1)
    expect(totalSyncFsCalls()).toBe(3)

    resetFsSpiesToReal()
    const second = resolveHiddenProbeCwd({ userDataPath: root })
    const third = resolveHiddenProbeCwd({ userDataPath: `${root}/` })
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(totalSyncFsCalls()).toBe(0)

    // Full-recompute parity check after invalidation.
    invalidateHiddenProbeCwd({ userDataPath: root })
    const recomputed = resolveHiddenProbeCwd({ userDataPath: root })
    expect(recomputed).toBe(first)
    expect(totalSyncFsCalls()).toBe(3)
  })

  it('caches different roots separately, including the tmpdir fallback', () => {
    delete process.env.ORCA_USER_DATA_PATH
    const rootA = join(tempDir, 'root-a')
    const rootB = join(tempDir, 'root-b')

    const cwdA = resolveHiddenProbeCwd({ userDataPath: rootA })
    const cwdB = resolveHiddenProbeCwd({ userDataPath: rootB })
    const cwdFallback = resolveHiddenProbeCwd()

    expect(cwdA).not.toBe(cwdB)
    expect(cwdA).not.toBe(cwdFallback)
    expect(cwdB).not.toBe(cwdFallback)
    expect(totalSyncFsCalls()).toBe(9)

    resetFsSpiesToReal()
    expect(resolveHiddenProbeCwd({ userDataPath: rootA })).toBe(cwdA)
    expect(resolveHiddenProbeCwd({ userDataPath: rootB })).toBe(cwdB)
    expect(resolveHiddenProbeCwd()).toBe(cwdFallback)
    expect(totalSyncFsCalls()).toBe(0)

    // Invalidating one root leaves the other cached.
    invalidateHiddenProbeCwd({ userDataPath: rootA })
    expect(resolveHiddenProbeCwd({ userDataPath: rootB })).toBe(cwdB)
    expect(totalSyncFsCalls()).toBe(0)
    expect(resolveHiddenProbeCwd({ userDataPath: rootA })).toBe(cwdA)
    expect(totalSyncFsCalls()).toBe(3)
  })

  it('recovers and succeeds in runAgentModelCatalogListing after the cached folder is deleted', async () => {
    const root = join(tempDir, 'catalog-recovery')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    actualFs.rmSync(cwd, { recursive: true, force: true })

    const output = await runAgentModelCatalogListing(
      {
        command: process.execPath,
        args: ['-e', 'process.stdout.write("catalog-ok")'],
        cwd
      },
      { site: 'hidden-probe-cwd-test', timeoutMs: 10_000 }
    )

    expect(output).toBe('catalog-ok')
    expect(actualFs.existsSync(cwd)).toBe(true)

    // After recovery, the cache is warm again and subsequent resolves make zero fs calls.
    resetFsSpiesToReal()
    expect(resolveHiddenProbeCwd({ userDataPath: root })).toBe(cwd)
    expect(totalSyncFsCalls()).toBe(0)
  })

  it('recovers and succeeds in runCodexAppServerSession after the cached folder is deleted', async () => {
    const root = join(tempDir, 'codex-session-recovery')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    actualFs.rmSync(cwd, { recursive: true, force: true })

    const result = await runCodexAppServerSession(
      {
        command: process.execPath,
        args: ['-e', CODEX_INIT_SERVER_SCRIPT],
        cwd,
        cliPath: null,
        timeoutMs: 10_000,
        allowHost: false
      },
      async (rpc) => rpc.request('ping')
    )

    expect(result).toEqual({ pong: true })
    expect(actualFs.existsSync(cwd)).toBe(true)
  })

  it('recovers and succeeds in fetchMuseRateLimits when the cached folder vanishes mid-probe', async () => {
    const root = join(tempDir, 'muse-recovery')
    process.env.ORCA_USER_DATA_PATH = root
    const cachedCwd = resolveHiddenProbeCwd()
    actualFs.rmSync(cachedCwd, { recursive: true, force: true })

    let attempts = 0
    let sawMissingCwd = false
    const reading = await fetchMuseRateLimits({
      resolveEnvironment: async () => ({}),
      resolveCommand: async () => '/usr/local/bin/muse',
      runCommand: async (spec) => {
        attempts += 1
        if (spec.cwd && !actualFs.existsSync(spec.cwd)) {
          sawMissingCwd = true
          throw Object.assign(new Error(`spawn ${spec.program} ENOENT`), {
            code: 'ENOENT',
            path: spec.program
          })
        }
        if (spec.args?.includes('--help')) {
          return {
            code: 0,
            signal: null,
            stdout: 'Commands:\n  usage  Show usage\n',
            stderr: '',
            timedOut: false
          }
        }
        return {
          code: 0,
          signal: null,
          stdout: JSON.stringify({
            schemaVersion: 1,
            allowance: {
              window: { usedPercent: 12 },
              weekly: { usedPercent: 34 }
            }
          }),
          stderr: '',
          timedOut: false
        }
      }
    })

    expect(reading.status).toBe('ok')
    expect(sawMissingCwd).toBe(true)
    expect(attempts).toBe(3)
    expect(actualFs.existsSync(cachedCwd)).toBe(true)
  })

  it('recovers and succeeds in fetchCodexRateLimits when the cached folder is deleted', async () => {
    const root = join(tempDir, 'codex-rate-limit-recovery')
    const codexHome = join(tempDir, 'codex-home')
    actualFs.mkdirSync(codexHome, { recursive: true })
    actualFs.writeFileSync(
      join(codexHome, 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: 'sk-test' })
    )
    process.env.ORCA_USER_DATA_PATH = root
    const cachedCwd = resolveHiddenProbeCwd()
    actualFs.rmSync(cachedCwd, { recursive: true, force: true })
    httpFetchSpy.mockRejectedValue(new Error('no backend metadata needed'))

    let spawnAttempts = 0
    codexWorkerSpawnSpy.mockImplementation((spec: { cwd?: string; program: string }) => {
      spawnAttempts += 1
      const state: {
        killed: boolean
        exitCode: number | null
        signalCode: NodeJS.Signals | null
      } = {
        killed: false,
        exitCode: null,
        signalCode: null
      }
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), {
          write: (raw: string) => {
            if (spec.cwd && !actualFs.existsSync(spec.cwd)) {
              queueMicrotask(() => {
                child.emit(
                  'error',
                  Object.assign(new Error(`spawn ${spec.program} ENOENT`), {
                    code: 'ENOENT',
                    path: spec.program
                  })
                )
                child.emit('close', null, null)
              })
              return true
            }
            const parsed: unknown = JSON.parse(raw.trim())
            if (typeof parsed !== 'object' || parsed === null) {
              return true
            }
            const id = 'id' in parsed && typeof parsed.id === 'number' ? parsed.id : null
            const method =
              'method' in parsed && typeof parsed.method === 'string' ? parsed.method : null
            if (method === 'initialize' && id != null) {
              queueMicrotask(() => {
                child.stdout.emit('data', Buffer.from(`${JSON.stringify({ id, result: {} })}\n`))
              })
            } else if (method === 'account/rateLimits/read' && id != null) {
              queueMicrotask(() => {
                child.stdout.emit(
                  'data',
                  Buffer.from(
                    `${JSON.stringify({
                      id,
                      result: {
                        rateLimits: {
                          primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: null },
                          secondary: null
                        }
                      }
                    })}\n`
                  )
                )
              })
            }
            return true
          },
          end: vi.fn()
        }),
        kill: vi.fn((signal?: NodeJS.Signals) => {
          child.killed = true
          child.signalCode = signal ?? 'SIGTERM'
          queueMicrotask(() => child.emit('close', null, child.signalCode))
          return true
        }),
        ...state
      })
      return child
    })

    const limits = await fetchCodexRateLimits({ codexHomePath: codexHome })
    expect(limits.status).toBe('ok')
    expect(limits.session?.usedPercent).toBe(25)
    expect(spawnAttempts).toBe(2)
    expect(actualFs.existsSync(cachedCwd)).toBe(true)
  })

  it('shares in-flight recovery when concurrent probes hit the same vanished folder', async () => {
    const root = join(tempDir, 'concurrent-recovery')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    actualFs.rmSync(cwd, { recursive: true, force: true })

    const enoent = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })
    const [first, second] = await Promise.all([
      recoverHiddenProbeCwd(cwd, enoent),
      recoverHiddenProbeCwd(cwd, enoent)
    ])

    expect(first).toBe(cwd)
    expect(second).toBe(cwd)
    expect(actualFs.existsSync(cwd)).toBe(true)
  })

  it('does not invalidate or recover on ENOENT when the cached folder still exists', async () => {
    const root = join(tempDir, 'executable-missing')
    const cwd = resolveHiddenProbeCwd({ userDataPath: root })
    resetFsSpiesToReal()

    const enoent = Object.assign(new Error('spawn missing-cli ENOENT'), { code: 'ENOENT' })
    expect(await recoverHiddenProbeCwd(cwd, enoent)).toBeNull()
    expect(resolveHiddenProbeCwd({ userDataPath: root })).toBe(cwd)
    expect(totalSyncFsCalls()).toBe(0)
  })

  it('still throws and never caches when resolved path is root-like', () => {
    const root = join(tempDir, 'unsafe-root')

    fsSpies.realpathSync.mockReturnValueOnce('/')
    expect(() => resolveHiddenProbeCwd({ userDataPath: root })).toThrow(
      'Hidden probe cwd is not a safe directory: /'
    )

    fsSpies.realpathSync.mockReturnValueOnce('C:\\')
    expect(() => resolveHiddenProbeCwd({ userDataPath: root })).toThrow(
      'Hidden probe cwd is not a safe directory: C:\\'
    )

    // Neither failure was cached; a valid resolve now succeeds and caches.
    resetFsSpiesToReal()
    const valid = resolveHiddenProbeCwd({ userDataPath: root })
    expect(totalSyncFsCalls()).toBe(3)
    resetFsSpiesToReal()
    expect(resolveHiddenProbeCwd({ userDataPath: root })).toBe(valid)
    expect(totalSyncFsCalls()).toBe(0)

    // After invalidation, fresh validation still rejects a root-like path.
    invalidateHiddenProbeCwd({ userDataPath: root })
    fsSpies.realpathSync.mockReturnValueOnce('/')
    expect(() => resolveHiddenProbeCwd({ userDataPath: root })).toThrow(
      'Hidden probe cwd is not a safe directory: /'
    )
    expect(valid).toContain('rate-limit-pty-cwd')
  })
})
