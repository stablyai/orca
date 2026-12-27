import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { errorMessage } from '#shared/errors/error-message'
import { runProcess } from '@orca/process-host'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'
import { daemonHostStagingName } from '../executable-host/windows/daemon-host-reclaim'
import { getDaemonHostRootDir } from '../executable-host/windows/daemon-host-relocation'

const READY_FILE = 'ready-for'
const REFUSED_FILE = 'refused-for'
const COPY_NAME = /^orca-runtime-[0-9a-f]{16}\.exe$/
const HASH_CHUNK_BYTES = 1024 * 1024
/** Leaves the main process idle most of the time while it hashes for the next daemon. */
const BACKGROUND_CHUNK_PAUSE_MS = 10
/** Lets the window and the first terminals settle before the copy competes for disk and antivirus. */
const BACKGROUND_START_DELAY_MS = 15_000
const FIRST_RUN_TIMEOUT_MS = 30_000

let preparing: Promise<string | null> | null = null
let backgroundScheduled = false

const versionRoot = (): string => join(getDaemonHostRootDir(), getAppEnvironment().getVersion())

/** A rename moves the change time, so `content` leaves it out to match a file before and after one. */
async function describeFile(path: string): Promise<{ content: string; full: string }> {
  const { ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true })
  const content = `${ino}-${size}-${mtimeNs}`
  return { content, full: `${content}-${ctimeNs}` }
}

type AotRuntimeCopyGap = 'copy_not_ready' | 'copy_unusable'
let gap: AotRuntimeCopyGap = 'copy_not_ready'

/** Why the last lookup found no copy: still to be made, or refused for this installed file. */
export const aotRuntimeCopyGap = (): AotRuntimeCopyGap => gap

/** This version's copy if it and the installed file are untouched since both were checked; a few file reads. */
export async function findVerifiedAotRuntimeCopy(source: string): Promise<string | null> {
  gap = 'copy_not_ready'
  const directory = join(versionRoot(), 'bun-aot')
  const read = (file: string) => readFile(join(directory, file), 'utf8').catch(() => '')
  try {
    const [sourceNow, record, refused] = await Promise.all([
      describeFile(source),
      read(READY_FILE),
      read(REFUSED_FILE)
    ])
    if (refused === sourceNow.full) {
      gap = 'copy_unusable'
      return null
    }
    const [name = '', installed, copied] = record.split('\n')
    if (!COPY_NAME.test(name) || sourceNow.full !== installed) {
      return null
    }
    const copy = join(directory, name)
    return (await describeFile(copy)).full === copied ? copy : null
  } catch {
    return null
  }
}

/** Null when the file changed while it was read. */
async function hashSettledFile(
  path: string,
  pauseMs: number
): Promise<{ sha256: string; content: string; full: string } | null> {
  const before = await describeFile(path)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: HASH_CHUNK_BYTES })) {
    hash.update(chunk)
    if (pauseMs > 0) {
      await delay(pauseMs)
    }
  }
  const after = await describeFile(path)
  return after.full === before.full ? { sha256: hash.digest('hex'), ...after } : null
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
  const installed = await hashSettledFile(source, pauseMs)
  if (!installed) {
    return null
  }
  const directory = join(versionRoot(), 'bun-aot')
  const name = `orca-runtime-${installed.sha256.slice(0, 16)}.exe`
  const copy = join(directory, name)
  // Not tried again until the installed file changes, or antivirus would report it at every launch.
  const refuse = async (problem: string): Promise<null> => {
    if ((await describeFile(source)).full === installed.full) {
      console.warn(`[daemon] The Bun runtime copy is unusable: ${problem}`)
      await writeFile(join(directory, REFUSED_FILE), installed.full)
    }
    return null
  }
  // Launches reclaim staging folders whose writer has exited, so quitting mid-copy leaves nothing for good.
  const staging = join(
    versionRoot(),
    daemonHostStagingName(process.pid, randomBytes(4).toString('hex'))
  )
  await Promise.all([mkdir(directory, { recursive: true }), mkdir(staging, { recursive: true })])
  try {
    let verified = await hashSettledFile(copy, pauseMs).catch(() => null)
    if (verified?.sha256 !== installed.sha256) {
      const staged = join(staging, name)
      await copyFile(source, staged)
      verified = await hashSettledFile(staged, pauseMs).catch(() => null)
      if (verified?.sha256 !== installed.sha256) {
        return await refuse('it was removed, blocked or changed')
      }
      await renameWithWindowsRetry(staged, copy)
    }
    const problem = await firstRunProblem(copy)
    if (problem !== undefined) {
      return problem === null ? null : await refuse(problem)
    }
    const published = await describeFile(copy).catch(() => null)
    if (published?.content !== verified.content) {
      return await refuse('it was removed or changed after its first run')
    }
    const record = join(staging, READY_FILE)
    await writeFile(record, `${name}\n${installed.full}\n${published.full}`)
    await renameWithWindowsRetry(record, join(directory, READY_FILE))
    await rm(join(directory, REFUSED_FILE), { force: true })
    return copy
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** Hashes both files and publishes the copy; callers that find a run in progress share it. */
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
      if (!(await findVerifiedAotRuntimeCopy(source)) && gap !== 'copy_unusable') {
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
