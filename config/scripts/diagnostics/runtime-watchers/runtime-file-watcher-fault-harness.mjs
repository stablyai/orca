import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

const MAIN_BUNDLE_DIR = resolve('out/main')
const ENTRY_PATH = join(MAIN_BUNDLE_DIR, 'parcel-watcher-process-entry.js')
// Why: release gates run this harness against older tags, which kept the supervisor under main/ipc/.
const SUPERVISOR_SOURCE = [
  ['filesystem/watcher-process/supervision'],
  ['ipc', 'filesystem/watcher-process/supervision'],
  ['ipc', 'filesystem/watcher-process']
]
  .map((folder) => resolve('src/main', ...folder, 'parcel-watcher-process-supervisor.ts'))
  .find((candidate) => existsSync(candidate))
const WAIT_TIMEOUT_MS = 15_000
const require = createRequire(import.meta.url)

function withTimeout(promise, label) {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(
      () => rejectPromise(new Error(`Timed out waiting for ${label}`)),
      WAIT_TIMEOUT_MS
    )
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolvePromise(value)
      },
      (error) => {
        clearTimeout(timer)
        rejectPromise(error)
      }
    )
  })
}

function nextMatchingEvent(register, predicate, label) {
  return withTimeout(
    new Promise((resolveEvent) => {
      register((events) => {
        if (events.some(predicate)) {
          resolveEvent(events)
        }
      })
    }),
    label
  )
}

async function loadSupervisor(outfile) {
  await build({
    entryPoints: [SUPERVISOR_SOURCE],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    external: ['@parcel/watcher', 'electron'],
    logLevel: 'silent'
  })
  return require(outfile).WatcherProcessSupervisor
}

// Why: release cuts run this harness from older tags too; #24863 moved the child and canary into `slot`.
function watcherSlot(supervisor) {
  return supervisor.slot ?? supervisor
}

async function main() {
  if (process.platform === 'win32') {
    console.log('[runtime-file-watcher-fault] SKIP: SIGSEGV oracle is macOS/Linux only')
    return
  }
  if (!SUPERVISOR_SOURCE) {
    throw new Error('Missing parcel-watcher-process-supervisor.ts in this checkout')
  }
  if (!existsSync(ENTRY_PATH)) {
    throw new Error(`Missing ${ENTRY_PATH}; run pnpm run build:electron-vite first`)
  }

  // Start finally at first mkdtemp: realpath/bundle/construction may fail; remove original temp path if canonicalization never completes.
  let createdRootPath
  let supervisorBundlePath
  let rootPath
  let supervisor
  let subscription
  let watcherCanaryDir
  let eventListener = () => undefined
  let rejectWatcherError
  const watcherError = new Promise((_, reject) => {
    rejectWatcherError = reject
  })
  // Attach early so a callback rejection before the race cannot become unhandled.
  watcherError.catch(() => undefined)

  try {
    createdRootPath = await mkdtemp(join(tmpdir(), 'orca-runtime-watcher-fault-'))
    // Why: the supervisor forks its entry from its own __dirname (#54378), so the bundle must sit in out/main.
    supervisorBundlePath = join(
      MAIN_BUNDLE_DIR,
      `.runtime-watcher-fault-harness-${randomUUID()}.cjs`
    )
    // Match Parcel’s canonical event paths; macOS tmpdir may use /var symlink spelling.
    rootPath = await realpath(createdRootPath)
    const WatcherProcessSupervisor = await loadSupervisor(supervisorBundlePath)
    supervisor = new WatcherProcessSupervisor()

    let resolveInterruption
    const interrupted = withTimeout(
      new Promise((resolveWait) => {
        resolveInterruption = resolveWait
      }),
      'automatic watcher resubscription'
    )
    subscription = await supervisor.subscribe(
      rootPath,
      (error, events) => {
        if (error) {
          // Surface watcher-callback errors through harness promise; async throws escape main’s cleanup.
          rejectWatcherError(error)
          return
        }
        eventListener(events)
      },
      { ignore: ['.git', 'node_modules'] },
      {
        delivery: { includeDirectoryMetadata: true, maxEventsPerBatch: 200 },
        onInterruption: () => resolveInterruption()
      }
    )
    watcherCanaryDir = watcherSlot(supervisor).canaryDir

    const beforeEvent = nextMatchingEvent(
      (listener) => {
        eventListener = listener
      },
      (event) => event.path === join(rootPath, 'before.txt'),
      'pre-crash watch event'
    )
    await writeFile(join(rootPath, 'before.txt'), 'before')
    await Promise.race([beforeEvent, watcherError])

    const firstChildPid = watcherSlot(supervisor).child?.pid
    if (!firstChildPid) {
      throw new Error('Watcher supervisor did not expose a live child')
    }
    process.kill(firstChildPid, 'SIGSEGV')
    await Promise.race([interrupted, watcherError])

    const replacementChildPid = watcherSlot(supervisor).child?.pid
    if (!replacementChildPid || replacementChildPid === firstChildPid) {
      throw new Error('Watcher supervisor did not replace the faulted child')
    }
    const afterEvent = nextMatchingEvent(
      (listener) => {
        eventListener = listener
      },
      (event) => event.path === join(rootPath, 'after.txt'),
      'post-crash watch event'
    )
    await writeFile(join(rootPath, 'after.txt'), 'after')
    await Promise.race([afterEvent, watcherError])

    console.log(
      JSON.stringify({
        hostPid: process.pid,
        killedWatcherPid: firstChildPid,
        replacementWatcherPid: replacementChildPid,
        hostSurvived: true,
        automaticResubscribe: true,
        postCrashEventDelivered: true
      })
    )
  } finally {
    try {
      await subscription?.unsubscribe()
    } finally {
      supervisor?.dispose()
      await Promise.all([
        createdRootPath ? rm(createdRootPath, { recursive: true, force: true }) : Promise.resolve(),
        rootPath && rootPath !== createdRootPath
          ? rm(rootPath, { recursive: true, force: true })
          : Promise.resolve(),
        supervisorBundlePath ? rm(supervisorBundlePath, { force: true }) : Promise.resolve()
      ])
    }
  }
  if (watcherCanaryDir && existsSync(watcherCanaryDir)) {
    throw new Error(`Watcher supervisor leaked its canary directory: ${watcherCanaryDir}`)
  }
}

await main()
