import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import { runLegacySessionMigration } from './legacy-session-copy'
import { runLegacySessionMigrationInWorker } from './codex-legacy-sessions-worker-client'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createManagedAuth,
  createStore,
  getRuntimeCodexHomePath,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.userDataDir
  }
}))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))

const historyImports = vi.hoisted((): Promise<void>[] => [])
vi.mock(import('./legacy-history-migration'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    settleLegacyHistoryImport: (...args: Parameters<typeof actual.settleLegacyHistoryImport>) => {
      const settled = actual.settleLegacyHistoryImport(...args)
      historyImports.push(settled)
      return settled
    }
  }
})

const trackMock = vi.hoisted(() => vi.fn())
vi.mock('../../../telemetry/client', () => ({ track: trackMock }))

function trackedImportOutcomes(): string[] {
  return trackMock.mock.calls
    .filter(([event]) => event === 'codex_legacy_history_import')
    .map(([, props]: unknown[]) =>
      props && typeof props === 'object' && 'outcome' in props ? String(props.outcome) : ''
    )
}

function writeHistory(accountId: string, contents: string): string {
  const managedHomePath = createManagedAuth(
    testState.userDataDir,
    accountId,
    '{"account":"managed"}\n'
  )
  writeFileSync(join(managedHomePath, 'history.jsonl'), contents, 'utf-8')
  return managedHomePath
}

function blockSessionCopies(managedHomePath: string): void {
  // A file where a session folder must go: the session copy throws.
  mkdirSync(join(managedHomePath, 'sessions', 'nested'), { recursive: true })
  writeFileSync(join(managedHomePath, 'sessions', 'nested', 'rollout.jsonl'), '{}', 'utf-8')
  mkdirSync(join(getRuntimeCodexHomePath(), 'sessions'), { recursive: true })
  writeFileSync(join(getRuntimeCodexHomePath(), 'sessions', 'nested'), 'not a folder', 'utf-8')
}

function migrationMarkerPath(): string {
  return join(testState.userDataDir, 'codex-runtime-home', 'migration-v1.json')
}

async function waitForImportOutcomes(outcomes: string[]): Promise<void> {
  await vi.waitFor(() => expect(trackedImportOutcomes()).toEqual(outcomes), { timeout: WAIT_MS })
}

const activeServices: { prepareForCodexLaunchAsync: () => Promise<string | null> }[] = []

let bundledWorkerDir = ''
let bundledWorkerPath = ''

async function installRealWorkerHost(): Promise<void> {
  const { setHeavyWorkerHost } = await import('../../../utility-worker-host/heavy-worker-spawn')
  const { spawnWorkerThread } = await import('../../../worker-threads/worker-thread-spawn')
  setHeavyWorkerHost({
    spawn: (_filename, options) => spawnWorkerThread(bundledWorkerPath, options),
    retry: () => undefined,
    pauseMessage: () => null
  })
}

async function constructService(store = createStore(createSettings())) {
  const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture store implements what the service reads.
  const service = new CodexRuntimeHomeService(store as never)
  activeServices.push(service)
  return service
}

async function drainActiveServices(): Promise<void> {
  for (const service of activeServices.splice(0)) {
    await service.prepareForCodexLaunchAsync()
  }
  await Promise.all(historyImports.splice(0))
}

// A later launch starts after the previous process ended. Overlapping them on Windows lets the
// earlier launch's history read hold the state file open while the next launch's blocking rename
// retries park the event loop that would close it, so the rename fails with EPERM.
async function relaunchService() {
  await drainActiveServices()
  vi.resetModules()
  await installRealWorkerHost()
  const service = await constructService()
  await service.prepareForCodexLaunchAsync()
  await Promise.all(historyImports.splice(0))
  return service
}

async function startService(): Promise<void> {
  await constructService()
  await waitForHistorySettled()
}

// Settled: the history import landed or was skipped, so nothing more is owed.
async function waitForHistorySettled(): Promise<void> {
  await vi.waitFor(
    () =>
      expect(readFileSync(historyStatePath(), 'utf-8')).toContain('"historyImportSettled":true'),
    { timeout: WAIT_MS }
  )
}

function historyStatePath(): string {
  return join(testState.userDataDir, 'codex-runtime-home', 'migration-v1-history.json')
}

// Slow CI hosts take seconds to construct the service.
const WAIT_MS = 20_000

async function removeAccountHome(managedHomePath: string): Promise<void> {
  const { CodexManagedHomeLifecycle } =
    await import('../../managed-homes/codex-managed-home-lifecycle')
  const { CodexManagedHomePath } = await import('../../managed-homes/codex-managed-home-path')
  await new CodexManagedHomeLifecycle(new CodexManagedHomePath()).safeRemove(
    managedHomePath,
    'account-1'
  )
}

const fsHooks = vi.hoisted(
  (): {
    afterRead: Map<string, () => void>
    linkError: NodeJS.ErrnoException | null
    failedCopies: Set<string>
  } => ({
    afterRead: new Map(),
    linkError: null,
    failedCopies: new Set()
  })
)
vi.mock(import('node:fs'), async (importOriginal) => {
  const actual = await importOriginal()
  const copyFileSync = (...args: Parameters<typeof actual.copyFileSync>): void => {
    if (fsHooks.failedCopies.has(String(args[1]))) {
      throw Object.assign(new Error('copy failed'), { code: 'EIO' })
    }
    actual.copyFileSync(...args)
  }
  return { ...actual, default: { ...actual, copyFileSync }, copyFileSync }
})
vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const actual = await importOriginal()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards every overload unchanged.
  const readFile = (async (...args: Parameters<typeof actual.readFile>) => {
    const contents = await actual.readFile(...args)
    fsHooks.afterRead.get(String(args[0]))?.()
    return contents
  }) as typeof actual.readFile
  const link = async (...args: Parameters<typeof actual.link>): Promise<void> => {
    if (fsHooks.linkError) {
      throw fsHooks.linkError
    }
    await actual.link(...args)
  }
  return { ...actual, default: { ...actual, readFile, link }, readFile, link }
})

vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    homedir: () => testState.fakeHomeDir
  }
})

describe('CodexRuntimeHomeService', () => {
  beforeAll(() => {
    bundledWorkerDir = mkdtempSync(join(tmpdir(), 'orca-legacy-worker-bundle-'))
    bundledWorkerPath = join(bundledWorkerDir, 'codex-legacy-sessions-worker-entry.cjs')
    buildSync({
      entryPoints: [
        fileURLToPath(new URL('./codex-legacy-sessions-worker-entry.ts', import.meta.url))
      ],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: bundledWorkerPath
    })
  })

  afterAll(() => {
    if (bundledWorkerDir) {
      rmSync(bundledWorkerDir, { recursive: true, force: true })
    }
  })

  beforeEach(async () => {
    setupRuntimeHomeTest()
    await installRealWorkerHost()
  })

  afterEach(async () => {
    await drainActiveServices()
    fsHooks.afterRead.clear()
    fsHooks.linkError = null
    fsHooks.failedCopies.clear()
    trackMock.mockClear()
    teardownRuntimeHomeTest()
  })

  it('creates the shared history from legacy histories when none exists', async () => {
    const runtimeHistoryPath = join(getRuntimeCodexHomePath(), 'history.jsonl')
    writeHistory('account-1', '{"id":"a-1"}\n{"id":"both"}\n')
    writeHistory('account-2', '{"id":"both"}\n{"id":"b-1"}\n')

    await startService()

    expect(readFileSync(runtimeHistoryPath, 'utf-8')).toBe(
      '{"id":"a-1"}\n{"id":"both"}\n{"id":"b-1"}\n'
    )
    expect(trackedImportOutcomes()).toEqual(['imported'])
  })

  // File symlinks need Developer Mode or elevation on Windows.
  it.skipIf(process.platform === 'win32')(
    'imports a linked account history and ignores an account folder without a home folder',
    async () => {
      const elsewhere = join(testState.userDataDir, 'elsewhere-history.jsonl')
      writeFileSync(elsewhere, '{"id":"linked-1"}\n', 'utf-8')
      const managedHomePath = createManagedAuth(
        testState.userDataDir,
        'account-1',
        '{"account":"managed"}\n'
      )
      symlinkSync(elsewhere, join(managedHomePath, 'history.jsonl'))
      const orphan = join(testState.userDataDir, 'codex-accounts', 'orphan')
      mkdirSync(orphan, { recursive: true })
      writeFileSync(join(orphan, 'home'), 'not a folder', 'utf-8')

      await startService()

      expect(readFileSync(join(getRuntimeCodexHomePath(), 'history.jsonl'), 'utf-8')).toBe(
        '{"id":"linked-1"}\n'
      )
      expect(readFileSync(elsewhere, 'utf-8')).toBe('{"id":"linked-1"}\n')
    }
  )

  it('never writes an existing shared history, and account removal keeps the account history', async () => {
    const runtimeHistoryPath = join(getRuntimeCodexHomePath(), 'history.jsonl')
    writeFileSync(runtimeHistoryPath, '{"id":"shared-1"}', 'utf-8')
    const managedHomePath = writeHistory('account-1', '{"id":"legacy-1"}\n')

    await constructService()
    // Startup itself must not rewrite it, before the import settles.
    expect(readFileSync(runtimeHistoryPath, 'utf-8')).toBe('{"id":"shared-1"}')
    await waitForHistorySettled()
    await removeAccountHome(managedHomePath)

    expect(readFileSync(runtimeHistoryPath, 'utf-8')).toBe('{"id":"shared-1"}')
    expect(trackedImportOutcomes()).toEqual(['skipped_existing'])
    expect(readFileSync(join(managedHomePath, 'history.jsonl'), 'utf-8')).toBe(
      '{"id":"legacy-1"}\n'
    )
  })

  it('keeps no conflict copy while a session pass fails, then the latest bytes once it succeeds', async () => {
    const runtimeSessionsDir = join(getRuntimeCodexHomePath(), 'sessions')
    mkdirSync(runtimeSessionsDir, { recursive: true })
    writeFileSync(join(runtimeSessionsDir, 'session.json'), '{"runtime":1}', 'utf-8')
    const managedHomePath = writeHistory('account-1', '{"id":"a-1"}\n')
    mkdirSync(join(managedHomePath, 'sessions'), { recursive: true })
    writeFileSync(join(managedHomePath, 'sessions', 'session.json'), '{"legacy":1}', 'utf-8')
    blockSessionCopies(writeHistory('account-2', '{"id":"b-1"}\n'))
    await constructService()
    await waitForImportOutcomes(['imported'])
    writeFileSync(join(managedHomePath, 'sessions', 'session.json'), '{"legacy":2}', 'utf-8')
    await relaunchService()

    expect(readdirSync(runtimeSessionsDir).sort()).toEqual(['nested', 'session.json'])

    rmSync(join(runtimeSessionsDir, 'nested'))
    await relaunchService()

    expect(
      readFileSync(join(runtimeSessionsDir, 'session.orca-legacy-account-1.json'), 'utf-8')
    ).toBe('{"legacy":2}')
    expect(existsSync(migrationMarkerPath())).toBe(true)
  })

  it('leaves no conflict copy behind when keeping another conflict fails', () => {
    const runtimeSessionsDir = join(getRuntimeCodexHomePath(), 'sessions')
    mkdirSync(runtimeSessionsDir, { recursive: true })
    writeFileSync(join(runtimeSessionsDir, 'a.json'), '{"runtime":"a"}', 'utf-8')
    writeFileSync(join(runtimeSessionsDir, 'b.json'), '{"runtime":"b"}', 'utf-8')
    const managedHomePath = writeHistory('account-1', '{"id":"a-1"}\n')
    mkdirSync(join(managedHomePath, 'sessions'), { recursive: true })
    writeFileSync(join(managedHomePath, 'sessions', 'a.json'), '{"legacy":"a"}', 'utf-8')
    writeFileSync(join(managedHomePath, 'sessions', 'b.json'), '{"legacy":"b"}', 'utf-8')
    fsHooks.failedCopies.add(join(runtimeSessionsDir, 'b.orca-legacy-account-1.json'))

    expect(() =>
      runLegacySessionMigration({
        managedAccountsRoot: join(testState.userDataDir, 'codex-accounts'),
        managedHomes: [managedHomePath],
        runtimeHomePath: getRuntimeCodexHomePath(),
        diagnosticsPath: join(
          testState.userDataDir,
          'codex-runtime-home',
          'migration-diagnostics.jsonl'
        )
      })
    ).toThrow('copy failed')

    expect(readdirSync(runtimeSessionsDir).sort()).toEqual(['a.json', 'b.json'])
    expect(existsSync(migrationMarkerPath())).toBe(false)
  })

  it('leaves a shared history Codex creates during the import as it is', async () => {
    const runtimeHistoryPath = join(getRuntimeCodexHomePath(), 'history.jsonl')
    const managedHomePath = writeHistory('account-1', '{"id":"legacy-1"}\n')
    fsHooks.afterRead.set(join(managedHomePath, 'history.jsonl'), () =>
      writeFileSync(runtimeHistoryPath, '{"id":"codex-new"}\n', 'utf-8')
    )

    await startService()

    expect(readFileSync(runtimeHistoryPath, 'utf-8')).toBe('{"id":"codex-new"}\n')
    expect(trackedImportOutcomes()).toEqual(['skipped_existing'])
  })

  it('writes no shared history where hard links are refused, and keeps the account history', async () => {
    const managedHomePath = writeHistory('account-1', '{"id":"legacy-1"}\n')
    fsHooks.linkError = Object.assign(new Error('no hard links'), { code: 'ENOTSUP' })

    await startService()

    expect(existsSync(join(getRuntimeCodexHomePath(), 'history.jsonl'))).toBe(false)
    expect(trackedImportOutcomes()).toEqual(['skipped_no_hard_links'])
    expect(readFileSync(join(managedHomePath, 'history.jsonl'), 'utf-8')).toBe(
      '{"id":"legacy-1"}\n'
    )
  })

  it('never overwrites an existing preserved session copy', async () => {
    const runtimeSessionsDir = join(getRuntimeCodexHomePath(), 'sessions')
    mkdirSync(runtimeSessionsDir, { recursive: true })
    writeFileSync(join(runtimeSessionsDir, 'session.json'), '{"turns":[1]}', 'utf-8')
    const occupiedPreservedPath = join(runtimeSessionsDir, 'session.orca-legacy-account-1.json')
    writeFileSync(occupiedPreservedPath, '{"turns":["kept"]}', 'utf-8')
    const managedHomePath = createManagedAuth(
      testState.userDataDir,
      'account-1',
      '{"account":"managed"}\n'
    )
    mkdirSync(join(managedHomePath, 'sessions'), { recursive: true })
    writeFileSync(join(managedHomePath, 'sessions', 'session.json'), '{"turns":[1,2]}', 'utf-8')

    // Session copies run off main; launch awaits them before Codex opens.
    const service = await constructService()
    await service.prepareForCodexLaunchAsync()

    expect(readFileSync(occupiedPreservedPath, 'utf-8')).toBe('{"turns":["kept"]}')
    expect(
      readFileSync(join(runtimeSessionsDir, 'session.orca-legacy-account-1-1.json'), 'utf-8')
    ).toBe('{"turns":[1,2]}')
    await waitForHistorySettled()
  })

  it('makes prepareForCodexLaunchAsync wait while legacy session copy runs, and honors selection changes during the wait', async () => {
    const managedHomePath = createManagedAuth(
      testState.userDataDir,
      'account-1',
      '{"account":"managed"}\n'
    )
    mkdirSync(join(managedHomePath, 'sessions'), { recursive: true })
    writeFileSync(join(managedHomePath, 'sessions', 'old.jsonl'), '{"id":"old-1"}\n', 'utf-8')

    const { setHeavyWorkerHost } = await import('../../../utility-worker-host/heavy-worker-spawn')
    const workerControl: { release: (() => void) | null } = { release: null }
    let markSpawned!: () => void
    const workerSpawned = new Promise<void>((resolve) => {
      markSpawned = resolve
    })
    let workerDataSeen: unknown = null
    setHeavyWorkerHost({
      spawn: (_filename, options) => {
        workerDataSeen = options.workerData
        const emitter = new EventEmitter()
        const fakeWorker = Object.assign(emitter, {
          postMessage: () => undefined,
          terminate: async () => 0
        })
        workerControl.release = () => {
          workerControl.release = null
          runLegacySessionMigration(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes the exact workerData shape.
            workerDataSeen as Parameters<typeof runLegacySessionMigration>[0]
          )
          emitter.emit('message', { type: 'done', ok: true })
        }
        markSpawned()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostedWorkerThread stub.
        return fakeWorker as unknown as HostedWorkerThread
      },
      retry: () => undefined,
      pauseMessage: () => null
    })

    try {
      const store = createStore(
        createSettings({
          realHomeRoutable: true,
          codexManagedAccounts: [
            createCodexAccountRecord('account-1', 'a@example.com', 'provider-1', managedHomePath)
          ],
          activeCodexManagedAccountId: 'account-1'
        })
      )
      const service = await constructService(store)
      let launchResolved = false
      const launchPromise = service.prepareForCodexLaunchAsync().then((path) => {
        launchResolved = true
        return path
      })

      await workerSpawned
      await Promise.resolve()
      expect(launchResolved).toBe(false)

      // Change selection while launch is waiting on the legacy copy.
      store.updateSettings({ activeCodexManagedAccountId: null })
      workerControl.release?.()

      const launchPath = await launchPromise
      expect(launchResolved).toBe(true)
      expect(launchPath).toBeNull()
      expect(readFileSync(join(getRuntimeCodexHomePath(), 'sessions', 'old.jsonl'), 'utf-8')).toBe(
        '{"id":"old-1"}\n'
      )
      expect(existsSync(migrationMarkerPath())).toBe(true)
    } finally {
      workerControl.release?.()
      await installRealWorkerHost()
    }
  })

  it('recovers when the legacy session worker dies mid-operation and retries on the next launch', async () => {
    const managedHomePath = createManagedAuth(
      testState.userDataDir,
      'account-1',
      '{"account":"managed"}\n'
    )
    mkdirSync(join(managedHomePath, 'sessions'), { recursive: true })
    writeFileSync(join(managedHomePath, 'sessions', 'old.jsonl'), '{"id":"old-1"}\n', 'utf-8')

    const { setHeavyWorkerHost } = await import('../../../utility-worker-host/heavy-worker-spawn')
    let terminateCalls = 0
    setHeavyWorkerHost({
      spawn: () => {
        const emitter = new EventEmitter()
        const fakeWorker = Object.assign(emitter, {
          postMessage: () => undefined,
          terminate: async () => {
            terminateCalls += 1
            return 0
          }
        })
        queueMicrotask(() => emitter.emit('exit', 137))
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostedWorkerThread stub.
        return fakeWorker as unknown as HostedWorkerThread
      },
      retry: () => undefined,
      pauseMessage: () => null
    })

    try {
      const service = await constructService()
      // Launch still succeeds instead of hanging when the helper dies.
      await service.prepareForCodexLaunchAsync()
      expect(terminateCalls).toBe(1)
      expect(existsSync(migrationMarkerPath())).toBe(false)
      expect(readFileSync(historyStatePath(), 'utf-8')).toContain('"sessionPassAttempts":1')
    } finally {
      await installRealWorkerHost()
    }

    // Next launch retries on the real worker and succeeds.
    await relaunchService()
    expect(existsSync(migrationMarkerPath())).toBe(true)
    expect(readFileSync(join(getRuntimeCodexHomePath(), 'sessions', 'old.jsonl'), 'utf-8')).toBe(
      '{"id":"old-1"}\n'
    )
  })

  it('times out, bounds stuck termination, and removes conflict copies created before interruption', async () => {
    const runtimeSessionsDir = join(getRuntimeCodexHomePath(), 'sessions')
    mkdirSync(runtimeSessionsDir, { recursive: true })
    const orphanConflict = join(runtimeSessionsDir, 'session.orca-legacy-account-1.json')
    writeFileSync(orphanConflict, '{"legacy":1}', 'utf-8')
    let terminateCalled = false
    const fakeWorker = Object.assign(new EventEmitter(), {
      postMessage: () => undefined,
      terminate: () => {
        terminateCalled = true
        return new Promise<number>(() => undefined)
      }
    })
    queueMicrotask(() => {
      fakeWorker.emit('message', { type: 'conflict-created', path: orphanConflict })
    })
    await expect(
      runLegacySessionMigrationInWorker(
        {
          managedAccountsRoot: join(testState.userDataDir, 'codex-accounts'),
          managedHomes: [],
          runtimeHomePath: getRuntimeCodexHomePath(),
          diagnosticsPath: join(
            testState.userDataDir,
            'codex-runtime-home',
            'migration-diagnostics.jsonl'
          )
        },
        {
          timeoutMs: 25,
          terminateGraceMs: 25,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostedWorkerThread stub.
          spawnWorker: () => fakeWorker as unknown as HostedWorkerThread
        }
      )
    ).rejects.toThrow('timed out')
    expect(terminateCalled).toBe(true)
    expect(existsSync(orphanConflict)).toBe(false)
  })

  it('bounds conflict cleanup concurrency and deadline when deletion stalls', async () => {
    const fakeWorker = Object.assign(new EventEmitter(), {
      postMessage: () => undefined,
      terminate: async () => 0
    })
    let activeRemovals = 0
    let maxConcurrentRemovals = 0
    let attemptedRemovals = 0
    queueMicrotask(() => {
      fakeWorker.emit('message', { type: 'conflict-created', path: '/tmp/c-1.json' })
      fakeWorker.emit('message', { type: 'conflict-created', path: '/tmp/c-2.json' })
      fakeWorker.emit('message', { type: 'conflict-created', path: '/tmp/c-3.json' })
      fakeWorker.emit('exit', 1)
    })
    await expect(
      runLegacySessionMigrationInWorker(
        {
          managedAccountsRoot: join(testState.userDataDir, 'codex-accounts'),
          managedHomes: [],
          runtimeHomePath: getRuntimeCodexHomePath(),
          diagnosticsPath: join(
            testState.userDataDir,
            'codex-runtime-home',
            'migration-diagnostics.jsonl'
          )
        },
        {
          timeoutMs: 100,
          terminateGraceMs: 40,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostedWorkerThread stub.
          spawnWorker: () => fakeWorker as unknown as HostedWorkerThread,
          removeFile: () => {
            attemptedRemovals += 1
            activeRemovals += 1
            maxConcurrentRemovals = Math.max(maxConcurrentRemovals, activeRemovals)
            return new Promise<void>(() => undefined)
          }
        }
      )
    ).rejects.toThrow('exited with code 1')
    expect(maxConcurrentRemovals).toBe(1)
    expect(attemptedRemovals).toBe(1)
  })

  it('keeps an actively progressing worker alive past a single inactivity window', async () => {
    const fakeWorker = Object.assign(new EventEmitter(), {
      postMessage: () => undefined,
      terminate: async () => 0
    })
    let ticks = 0
    const ticker = setInterval(() => {
      ticks += 1
      if (ticks < 4) {
        fakeWorker.emit('message', { type: 'progress' })
      } else {
        clearInterval(ticker)
        fakeWorker.emit('message', { type: 'done', ok: true })
      }
    }, 15)
    try {
      await runLegacySessionMigrationInWorker(
        {
          managedAccountsRoot: join(testState.userDataDir, 'codex-accounts'),
          managedHomes: [],
          runtimeHomePath: getRuntimeCodexHomePath(),
          diagnosticsPath: join(
            testState.userDataDir,
            'codex-runtime-home',
            'migration-diagnostics.jsonl'
          )
        },
        {
          timeoutMs: 35,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostedWorkerThread stub.
          spawnWorker: () => fakeWorker as unknown as HostedWorkerThread
        }
      )
    } finally {
      clearInterval(ticker)
    }
    expect(ticks).toBe(4)
  })

  it('holds account history sharing until legacy session migration finishes so original sessions are not skipped', async () => {
    const runtimeSessionsDir = join(getRuntimeCodexHomePath(), 'sessions')
    mkdirSync(runtimeSessionsDir, { recursive: true })
    writeFileSync(join(runtimeSessionsDir, 'shared.json'), '{"runtime":1}', 'utf-8')
    const managedHomePath = createManagedAuth(
      testState.userDataDir,
      'account-1',
      '{"account":"managed"}\n'
    )
    mkdirSync(join(managedHomePath, 'sessions'), { recursive: true })
    writeFileSync(
      join(managedHomePath, 'sessions', 'shared.json'),
      '{"legacy":"original"}',
      'utf-8'
    )

    const { setHeavyWorkerHost } = await import('../../../utility-worker-host/heavy-worker-spawn')
    const workerControl: { release: (() => void) | null } = { release: null }
    let markSpawned!: () => void
    const workerSpawned = new Promise<void>((resolve) => {
      markSpawned = resolve
    })
    setHeavyWorkerHost({
      spawn: (_filename, options) => {
        const emitter = new EventEmitter()
        const fakeWorker = Object.assign(emitter, {
          postMessage: () => undefined,
          terminate: async () => 0
        })
        workerControl.release = () => {
          workerControl.release = null
          runLegacySessionMigration(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes the exact workerData shape.
            options.workerData as Parameters<typeof runLegacySessionMigration>[0]
          )
          emitter.emit('message', { type: 'done', ok: true })
        }
        markSpawned()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostedWorkerThread stub.
        return fakeWorker as unknown as HostedWorkerThread
      },
      retry: () => undefined,
      pauseMessage: () => null
    })

    try {
      const store = createStore(
        createSettings({
          realHomeRoutable: true,
          codexManagedAccounts: [
            createCodexAccountRecord('account-1', 'a@example.com', 'provider-1', managedHomePath)
          ],
          activeCodexManagedAccountId: 'account-1'
        })
      )
      const service = await constructService(store)
      await workerSpawned
      // Account history sharing must not replace managedHome/sessions before the worker reads it.
      const sharePromise = service.prepareAccountHistory(managedHomePath)
      await Promise.resolve()
      expect(readFileSync(join(managedHomePath, 'sessions', 'shared.json'), 'utf-8')).toBe(
        '{"legacy":"original"}'
      )
      workerControl.release?.()
      await sharePromise

      expect(
        readFileSync(join(runtimeSessionsDir, 'shared.orca-legacy-account-1.json'), 'utf-8')
      ).toBe('{"legacy":"original"}')
      expect(existsSync(migrationMarkerPath())).toBe(true)
    } finally {
      workerControl.release?.()
      await installRealWorkerHost()
    }
  })

  it('skips pinned-home sharing when sharing turns off during migration and skips removed accounts after wait', async () => {
    const managedHomePath = createManagedAuth(
      testState.userDataDir,
      'account-1',
      '{"account":"managed"}\n'
    )
    mkdirSync(join(managedHomePath, 'sessions'), { recursive: true })
    writeFileSync(join(managedHomePath, 'sessions', 'pinned.json'), '{"id":"p1"}', 'utf-8')

    const { setHeavyWorkerHost } = await import('../../../utility-worker-host/heavy-worker-spawn')
    const workerControl: { release: (() => void) | null } = { release: null }
    let markSpawned!: () => void
    const workerSpawned = new Promise<void>((resolve) => {
      markSpawned = resolve
    })
    setHeavyWorkerHost({
      spawn: (_filename, options) => {
        const emitter = new EventEmitter()
        const fakeWorker = Object.assign(emitter, {
          postMessage: () => undefined,
          terminate: async () => 0
        })
        workerControl.release = () => {
          workerControl.release = null
          runLegacySessionMigration(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes the exact workerData shape.
            options.workerData as Parameters<typeof runLegacySessionMigration>[0]
          )
          emitter.emit('message', { type: 'done', ok: true })
        }
        markSpawned()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostedWorkerThread stub.
        return fakeWorker as unknown as HostedWorkerThread
      },
      retry: () => undefined,
      pauseMessage: () => null
    })

    try {
      const store = createStore(
        createSettings({
          realHomeRoutable: true,
          codexShareHistoryAcrossAccounts: true,
          codexManagedAccounts: [
            createCodexAccountRecord('account-1', 'a@example.com', 'provider-1', managedHomePath)
          ],
          activeCodexManagedAccountId: null
        })
      )
      const service = await constructService(store)
      await workerSpawned

      let waitResolved = false
      const waitPromise = service.waitForLegacySessionMigration().then(() => {
        waitResolved = true
      })
      const pinnedPromise = service.prepareAccountHistoryForPinnedHome(managedHomePath)
      const removedPromise = service.prepareAccountHistory(managedHomePath)
      await Promise.resolve()
      expect(waitResolved).toBe(false)

      // Turn off sharing and remove the account while legacy migration is still running.
      store.updateSettings({
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: []
      })
      rmSync(join(managedHomePath, '.orca-managed-home'), { force: true })
      workerControl.release?.()

      await Promise.all([waitPromise, pinnedPromise, removedPromise])
      expect(waitResolved).toBe(true)
      // Neither pass replaced or unshared the removed account's sessions directory.
      expect(readFileSync(join(managedHomePath, 'sessions', 'pinned.json'), 'utf-8')).toBe(
        '{"id":"p1"}'
      )
      expect(existsSync(migrationMarkerPath())).toBe(true)
    } finally {
      workerControl.release?.()
      await installRealWorkerHost()
    }
  })
})
