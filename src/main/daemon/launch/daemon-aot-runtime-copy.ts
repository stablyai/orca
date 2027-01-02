import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { errorMessage } from '#shared/errors/error-message'
import { lock } from '#shared/filesystem/file-lock'
import { runProcess } from '@orca/process-host'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'
import { daemonHostStagingName } from '../executable-host/windows/daemon-host-reclaim'
import { getDaemonHostRootDir } from '../executable-host/windows/daemon-host-relocation'

/** The checked file's SHA-256 and the installed file's identity, written once the copy has run. */
const READY_FILE = 'ready-for'
const REFUSED_FILE = 'refused-for'
/** Leaves the disk idle most of the time while the next daemon's copy is made. */
const BACKGROUND_CHUNK_PAUSE_MS = 10
/** Lets the window and the first terminals settle before the copy competes for disk and antivirus. */
const BACKGROUND_START_DELAY_MS = 15_000
const READ_TIMEOUT_MS = 60_000
const FIRST_RUN_TIMEOUT_MS = 30_000

const versionRoot = (): string => join(getDaemonHostRootDir(), getAppEnvironment().getVersion())
const copyDirectory = (): string => join(versionRoot(), 'bun-aot')
const copyName = (sha256: string): string => `orca-runtime-${sha256.slice(0, 16)}.exe`
const readRecord = (file: string): Promise<string> =>
  readFile(join(copyDirectory(), file), 'utf8').catch(() => '')

/** A rename or a first run moves the change time, so `content` leaves it out. */
async function describeFile(path: string): Promise<{ content: string; full: string }> {
  const { ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true })
  const content = `${ino}-${size}-${mtimeNs}`
  return { content, full: `${content}-${ctimeNs}` }
}

const identityOf = async (...paths: string[]): Promise<string> =>
  (await Promise.all(paths.map(describeFile))).map(({ full }) => full).join('\n')

// Synchronous reads on a thread of its own: antivirus can hold one for seconds, which would block main or its I/O pool.
const readThreadSource = `
const { parentPort, workerData: { path, target, pauseMs } } = require('node:worker_threads')
const fs = require('node:fs')
const hash = require('node:crypto').createHash('sha256')
const chunk = Buffer.allocUnsafe(1024 * 1024)
const gate = new Int32Array(new SharedArrayBuffer(4))
const input = fs.openSync(path, 'r')
const output = target ? fs.openSync(target, 'wx') : undefined
for (let size; (size = fs.readSync(input, chunk, 0, chunk.length, null)) > 0; ) {
  hash.update(chunk.subarray(0, size))
  for (let done = 0; output !== undefined && done < size; ) {
    done += fs.writeSync(output, chunk, done, size - done)
  }
  if (pauseMs > 0) Atomics.wait(gate, 0, 0, pauseMs)
}
fs.closeSync(input)
if (output !== undefined) fs.closeSync(output)
parentPort.postMessage(hash.digest('hex'))
`

/** The file's SHA-256; with a target it is copied there in the same pass. */
async function hashFile(
  path: string,
  options: { target?: string; pauseMs?: number } = {}
): Promise<string> {
  const worker = spawnWorkerThread(readThreadSource, {
    eval: true,
    name: 'orca-runtime-copy',
    workerData: { path, ...options }
  })
  worker.unref()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('The reading thread ended early')))
      timer = setTimeout(
        () => reject(new Error(`Reading ${path} took over ${READ_TIMEOUT_MS} ms`)),
        READ_TIMEOUT_MS
      )
    })
  } finally {
    clearTimeout(timer)
    void worker.terminate()
  }
}

type AotRuntimeCopyGap = 'copy_not_ready' | 'copy_check_slow' | 'copy_unusable'
let gap: AotRuntimeCopyGap = 'copy_not_ready'

/** Why the last lookup found no copy: still to be made, still being checked, or refused for this installed file. */
export const aotRuntimeCopyGap = (): AotRuntimeCopyGap => gap

type CheckedCopy = { copy: string; identity: string }
let checked: Promise<CheckedCopy | null> | null = null

/** Reads both files in full, side by side. */
async function checkCopy(source: string): Promise<CheckedCopy | null> {
  const [sha256] = (await readRecord(READY_FILE)).split('\n')
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    return null
  }
  const copy = join(copyDirectory(), copyName(sha256))
  const identity = await identityOf(source, copy)
  const hashes = await Promise.all([hashFile(source), hashFile(copy)])
  if (hashes.some((hash) => hash !== sha256)) {
    console.warn('[daemon] The Bun runtime copy no longer matches the installed file')
    await rm(join(copyDirectory(), READY_FILE), { force: true })
    return null
  }
  return (await identityOf(source, copy)) === identity ? { copy, identity } : null
}

/** Once per app session, or again after either file changed; a launch can start it before it needs the result. */
export function startAotRuntimeCopyCheck(source: string): Promise<CheckedCopy | null> {
  checked ??= checkCopy(source).catch(() => null)
  return checked
}

/** This version's copy, if this session read both files in full and neither was touched since. */
export async function findVerifiedAotRuntimeCopy(
  source: string,
  waitMs: number
): Promise<string | null> {
  const deadline = new AbortController()
  const late = delay(waitMs, 'late' as const, { signal: deadline.signal, ref: false })
  late.catch(() => {})
  try {
    for (;;) {
      const found = await Promise.race([startAotRuntimeCopyCheck(source), late])
      if (found === 'late') {
        gap = 'copy_check_slow'
        return null
      }
      if (found && (await identityOf(source, found.copy).catch(() => '')) === found.identity) {
        return found.copy
      }
      checked = null
      if (!found) {
        const [refused, now] = await Promise.all([
          readRecord(REFUSED_FILE),
          identityOf(source).catch(() => null)
        ])
        gap = refused === now ? 'copy_unusable' : 'copy_not_ready'
        return null
      }
    }
  } finally {
    deadline.abort()
  }
}

/** Whether a copy is on record for the installed file as it is now; no proof that either is intact. */
export async function hasRecordedAotRuntimeCopy(source: string): Promise<boolean> {
  const [sha256, installed] = (await readRecord(READY_FILE)).split('\n')
  try {
    return (
      installed === (await identityOf(source)) &&
      (await stat(join(copyDirectory(), copyName(sha256)))).size === (await stat(source)).size
    )
  } catch {
    return false
  }
}

/**
 * Antivirus holds a new program's first start for seconds, so that start happens here and not under a terminal.
 * Null means it could not be tried, which says nothing about the copy.
 */
async function firstRunProblem(copy: string): Promise<string | undefined | null> {
  try {
    // The worker's launcher: starting a process blocks its thread for the whole scan.
    const { code, timedOut } = await (windowsDiscovery?.runVersion ?? runProcess)({
      program: copy,
      args: ['--version'],
      timeoutMs: FIRST_RUN_TIMEOUT_MS,
      maxOutputBytes: 4_096,
      terminationBarrier: true
    })
    return timedOut ? 'it did not finish' : code === 0 ? undefined : `it ended with code ${code}`
  } catch (error) {
    return error instanceof Error && 'syscall' in error && String(error.syscall).startsWith('spawn')
      ? errorMessage(error)
      : null
  }
}

async function prepareCopy(source: string, pauseMs: number): Promise<string | null> {
  const directory = copyDirectory()
  await mkdir(directory, { recursive: true })
  // Another Orca on this profile may be making the same copy; its result serves both.
  const release = await lock(join(directory, 'prepare'), {
    realpath: false,
    retries: 0,
    // Publishing is a rename of a checked file, so losing the lock is harmless.
    onCompromised: () => {}
  })
  // Launches reclaim staging folders whose writer has exited, so quitting mid-copy leaves nothing for good.
  const staging = join(
    versionRoot(),
    daemonHostStagingName(process.pid, randomBytes(4).toString('hex'))
  )
  try {
    await mkdir(staging, { recursive: true })
    const installed = (await describeFile(source)).full
    const staged = join(staging, 'copy.exe')
    const sha256 = await hashFile(source, { target: staged, pauseMs })
    if ((await describeFile(source)).full !== installed) {
      return null
    }
    // Not tried again until the installed file changes, or antivirus would report it at every launch.
    const refuse = async (problem: string): Promise<null> => {
      console.warn(`[daemon] The Bun runtime copy is unusable: ${problem}`)
      await writeFile(join(directory, REFUSED_FILE), installed)
      return null
    }
    const copy = join(directory, copyName(sha256))
    if ((await hashFile(copy, { pauseMs }).catch(() => null)) !== sha256) {
      if ((await hashFile(staged, { pauseMs }).catch(() => null)) !== sha256) {
        return await refuse('it was removed, blocked or changed')
      }
      await renameWithWindowsRetry(staged, copy)
    }
    const { content } = await describeFile(copy)
    const problem = await firstRunProblem(copy)
    if (problem !== undefined) {
      return problem === null ? null : await refuse(problem)
    }
    const identity = await identityOf(source, copy).catch(() => null)
    if (identity === null || (await describeFile(copy)).content !== content) {
      return await refuse('it was removed or changed after its first run')
    }
    const record = join(staging, READY_FILE)
    await writeFile(record, `${sha256}\n${installed}`)
    await renameWithWindowsRetry(record, join(directory, READY_FILE))
    await rm(join(directory, REFUSED_FILE), { force: true })
    checked = Promise.resolve({ copy, identity })
    return copy
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    await release().catch(() => {})
  }
}

let preparing: Promise<string | null> | null = null
let backgroundScheduled = false

/** Callers that find a run in progress share it. */
export function prepareAotRuntimeCopy(source: string, pauseMs = 0): Promise<string | null> {
  preparing ??= prepareCopy(source, pauseMs)
    .catch((error: unknown) => {
      console.warn('[daemon] Could not prepare the Bun runtime copy:', errorMessage(error))
      return null
    })
    .finally(() => {
      preparing = null
    })
  return preparing
}

/** For the next daemon: no terminal waits for it, and an unusable result only means Node again. */
export function scheduleAotRuntimeCopy(source: string): void {
  if (backgroundScheduled) {
    return
  }
  backgroundScheduled = true
  setTimeout(() => {
    void (async () => {
      const isSettled =
        (await hasRecordedAotRuntimeCopy(source)) ||
        (await readRecord(REFUSED_FILE)) === (await identityOf(source).catch(() => null))
      if (!isSettled) {
        const startedAt = performance.now()
        const copy = await prepareAotRuntimeCopy(source, BACKGROUND_CHUNK_PAUSE_MS)
        console.log(
          `[daemon] Bun runtime copy for the next daemon ${copy ? 'ready' : 'not ready'} after ${Math.round(performance.now() - startedAt)} ms`
        )
      }
      backgroundScheduled = false
    })()
  }, BACKGROUND_START_DELAY_MS).unref()
}
