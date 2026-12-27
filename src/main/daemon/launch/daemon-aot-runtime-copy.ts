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

/** This version's copy if it and the installed file are untouched since both were hashed; costs three file reads. */
export async function findVerifiedAotRuntimeCopy(source: string): Promise<string | null> {
  try {
    const directory = join(versionRoot(), 'bun-aot')
    const [name = '', installed, copied] = (
      await readFile(join(directory, READY_FILE), 'utf8')
    ).split('\n')
    if (!COPY_NAME.test(name)) {
      return null
    }
    const copy = join(directory, name)
    const [sourceNow, copyNow] = await Promise.all([describeFile(source), describeFile(copy)])
    return sourceNow.full === installed && copyNow.full === copied ? copy : null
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

/** Antivirus holds a new program's first start for seconds, so that start happens here and not under a terminal. */
async function runsOnce(copy: string): Promise<boolean> {
  // The worker's launcher: starting a process blocks its thread for the whole scan.
  const result = await (windowsDiscovery?.runVersion ?? runProcess)({
    program: copy,
    args: ['--version'],
    timeoutMs: FIRST_RUN_TIMEOUT_MS,
    maxOutputBytes: 4_096
  })
  return result.code === 0 && !result.timedOut
}

async function prepareCopy(source: string, pauseMs: number): Promise<string | null> {
  const installed = await hashSettledFile(source, pauseMs)
  if (!installed) {
    return null
  }
  const directory = join(versionRoot(), 'bun-aot')
  const name = `orca-runtime-${installed.sha256.slice(0, 16)}.exe`
  const copy = join(directory, name)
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
      verified = await hashSettledFile(staged, pauseMs)
      if (verified?.sha256 !== installed.sha256) {
        return null
      }
      await renameWithWindowsRetry(staged, copy)
    }
    if (!(await runsOnce(copy))) {
      return null
    }
    const published = await describeFile(copy)
    if (published.content !== verified.content) {
      return null
    }
    const record = join(staging, READY_FILE)
    await writeFile(record, `${name}\n${installed.full}\n${published.full}`)
    await renameWithWindowsRetry(record, join(directory, READY_FILE))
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
      if (!(await findVerifiedAotRuntimeCopy(source))) {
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
