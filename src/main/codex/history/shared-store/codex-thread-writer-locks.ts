import { constants } from 'node:fs'
import { access, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { DirectoryLinkError, lstatIfPresent } from '../../../filesystem/merged-directory-link'
import * as probeScripts from './codex-thread-lock-probe-scripts'

export const WRITER_LOCKS = 'thread-writer-locks'
const PROBE_TIMEOUT_MS = 10_000

// `unavailable`: no helper program could start (no perl, no flock(1), no PowerShell).
type ProbeAnswer = 'held' | 'idle' | 'unknown' | 'unavailable'
type LockHold =
  | { answer: ProbeAnswer }
  | {
      answer: 'ready'
      stillHeld: () => boolean
      releaseFirst: () => Promise<boolean>
      release: (killAfterMs?: number) => Promise<void>
    }

// `no-flock`: the sh helper found no flock(1) to run.
const HELPER_ANSWERS = new Set(['held', 'idle', 'unknown', 'ready', 'released', 'no-flock'])

// Not every distro ships /usr/bin/perl (NixOS keeps it elsewhere); the spawn then searches PATH.
const perlProgram = (): Promise<string> =>
  access('/usr/bin/perl', constants.X_OK).then(
    () => '/usr/bin/perl',
    () => 'perl'
  )

type ProbeSpec = { program: string; args: string[]; env?: NodeJS.ProcessEnv; stdin?: string }

// null when a helper started but gave no usable answer (a timeout, a crash, a spawn error that
// may pass); `unavailable` only when no helper program exists here.
export async function startCodexThreadLockProbe(
  dirs: string[],
  hold: boolean,
  threadIds: readonly string[] = [],
  onSpawn?: (pid: number) => void,
  sweepIds: readonly string[] = [],
  options: {
    allowShellFallback?: boolean
    signal?: AbortSignal
    perlPath?: string
    sweepViaStdin?: boolean
    windowsWriterProbe?: 'check' | 'wait'
    inspect?: boolean
  } = {}
): Promise<LockHold | null> {
  options.signal?.throwIfAborted()
  const sweepViaStdin = !hold && options.sweepViaStdin === true
  const stdin = sweepViaStdin ? `${sweepIds.map((id) => id.toLowerCase()).join('\n')}\n` : undefined
  const env = {
    ...process.env,
    ORCA_CODEX_THREAD_IDS: threadIds.join(',').toLowerCase(),
    ORCA_CODEX_SWEEP_IDS: sweepViaStdin ? '' : sweepIds.join(',').toLowerCase(),
    ...(sweepViaStdin ? { ORCA_CODEX_SWEEP_STDIN: '1' } : {})
  }
  const run = (spec: ProbeSpec): Promise<LockHold | null> =>
    runProbe(spec, hold, onSpawn, options.signal)
  if (process.platform === 'win32') {
    return run({
      program: windowsPowerShellPath(),
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', probeScripts.POWERSHELL_PROBE],
      env: {
        ...env,
        ORCA_CODEX_THREAD_LOCKS: dirs.join('|'),
        ORCA_CODEX_HOLD: options.windowsWriterProbe ?? (hold ? '1' : '0'),
        ORCA_CODEX_INSPECT: options.inspect ? '1' : '0'
      },
      stdin
    })
  }
  const args = [options.inspect ? 'inspect' : hold ? 'hold' : 'sweep', ...dirs]
  const perl = await run({
    program: options.perlPath ?? (await perlProgram()),
    args: ['-e', probeScripts.PERL_PROBE, '--', ...args],
    env,
    stdin
  })
  return perl?.answer === 'unavailable' && options.allowShellFallback !== false
    ? run({ program: '/bin/sh', args: ['-c', probeScripts.SH_PROBE, 'sh', ...args], env, stdin })
    : perl
}

export { probeCodexThreadWriterLock } from './codex-thread-writer-lock-inspect'

// A missing or unrunnable program; any other spawn error (EAGAIN, EMFILE) may pass, so stays busy.
function isMissingProgram(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'EACCES'
}

async function runProbe(
  spec: ProbeSpec,
  hold: boolean,
  onSpawn?: (pid: number) => void,
  signal?: AbortSignal
): Promise<LockHold | null> {
  signal?.throwIfAborted()
  let child: ChildProcessWithoutNullStreams
  try {
    child = spawnProcess({ program: spec.program, args: spec.args, env: spec.env, stdio: 'pipe' })
  } catch (error) {
    return isMissingProgram(error) ? { answer: 'unavailable' } : null
  }
  if (child.pid !== undefined) {
    onSpawn?.(child.pid)
  }
  let failedToStart = false
  const closed = new Promise<null>((resolve) => {
    child.once('close', () => resolve(null))
    child.once('error', (error) => {
      failedToStart = child.pid === undefined && isMissingProgram(error)
      resolve(null)
    })
  })
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', () => {})
  }
  if (spec.stdin !== undefined) {
    child.stdin.end(spec.stdin)
  }
  child.stderr.resume()
  const rl = createInterface({ input: child.stdout })
  const lines = rl[Symbol.asyncIterator]()
  const nextLine = async (): Promise<string | null> => {
    for (;;) {
      const line = await Promise.race([lines.next(), closed])
      if (!line || line.done) {
        return null
      }
      const text = String(line.value).trim()
      if (HELPER_ANSWERS.has(text)) {
        return text
      }
    }
  }
  const stop = async (killAfterMs = PROBE_TIMEOUT_MS): Promise<void> => {
    rl.close()
    child.stdin.end()
    const kill = setTimeout(() => child.kill(), killAfterMs)
    kill.unref?.()
    await closed
    clearTimeout(kill)
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill()
  }, PROBE_TIMEOUT_MS)
  timer.unref?.()
  const onAbort = (): boolean => child.kill()
  signal?.addEventListener('abort', onAbort, { once: true })
  let answer: string | null
  try {
    answer = await nextLine()
  } catch (error) {
    child.kill()
    await stop()
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
  if (signal?.aborted) {
    await stop()
    signal.throwIfAborted()
  }
  const stillHeld = (): boolean =>
    !timedOut && !child.killed && child.exitCode === null && child.signalCode === null
  if (answer === 'ready' && hold && stillHeld()) {
    return {
      answer,
      stillHeld,
      releaseFirst: async () => {
        child.stdin.write('first\n')
        const ack = setTimeout(() => child.kill(), PROBE_TIMEOUT_MS)
        ack.unref?.()
        try {
          return (await nextLine()) === 'released' && stillHeld()
        } finally {
          clearTimeout(ack)
        }
      },
      release: stop
    }
  }
  await stop()
  if ((answer === null && failedToStart) || answer === 'no-flock') {
    return { answer: 'unavailable' }
  }
  return !timedOut && (answer === 'held' || answer === 'idle' || answer === 'unknown')
    ? { answer }
    : null
}

export type ThreadLockSweepResult = 'swept' | 'unavailable' | 'unknown'

/** Sweeps named stale locks via stdin under `.coordination.lock`; skips per-lock shell fallback. */
export async function sweepCodexThreadLockFolder(
  locksDir: string,
  sweepIds: readonly string[],
  options: { signal?: AbortSignal; perlPath?: string } = {}
): Promise<ThreadLockSweepResult> {
  if (sweepIds.length === 0) {
    return 'swept'
  }
  const answer = (
    await startCodexThreadLockProbe([locksDir], false, [], undefined, sweepIds, {
      allowShellFallback: false,
      sweepViaStdin: true,
      ...options
    })
  )?.answer
  if (answer === 'idle' || answer === 'held') {
    return 'swept'
  }
  return answer === 'unavailable' ? answer : 'unknown'
}

/**
 * Sweeps a thread-writer-locks folder as Codex does and says whether a Codex may be writing there:
 * a lock counts only while some process holds it (any user, PID namespace or Windows session), and
 * coordination already taken (a writer starting, a publication) counts too. Free locks are deleted,
 * so one a Codex takes later has no stale twin elsewhere. Without the helper nothing is deleted
 * and any lock file left in the folder counts, as before.
 */
async function sweepCodexThreadLocks(locksDir: string): Promise<boolean> {
  const probe = await startCodexThreadLockProbe([locksDir], false)
  return probe && probe.answer !== 'unavailable'
    ? probe.answer !== 'idle'
    : keepsThreadLock(locksDir)
}

// `no-helper`: busy because no helper can run here to hold coordination.
export type LockFolderBusy = 'busy' | 'no-helper'

/**
 * Moves the account's lock folder into the store's (`move`) with both folders' coordination held
 * exclusively, after sweeping both: no Codex can take or release a thread lock in either meanwhile,
 * so no thread ends up guarded by two files (a release deletes its lock by path, which the link
 * would point at the other writer's file). `held`: a Codex holds a thread lock in the account; the
 * store's own held locks don't count. `busy`: coordination was taken, or a thread is locked in both.
 * `no-helper`: no helper can run here, and moving unheld could link around a lock taken meanwhile.
 */
export async function moveIdleThreadLockFolder(
  accountHome: string,
  storeHome: string,
  move: () => Promise<unknown>
): Promise<'moved' | 'held' | LockFolderBusy> {
  const accountLocks = join(accountHome, WRITER_LOCKS)
  // A coordination file a Codex created mid-move would go unheld.
  await mkdir(accountLocks, { recursive: true })
  const hold = await startCodexThreadLockProbe([accountLocks, join(storeHome, WRITER_LOCKS)], true)
  if (hold?.answer === 'held') {
    return 'held'
  }
  if (hold?.answer === 'unavailable') {
    return 'no-helper'
  }
  // Without both coordination locks the move could link around a lock taken meanwhile.
  if (!hold || !('release' in hold)) {
    return 'busy'
  }
  try {
    if (await hasThreadLockConflict(accountHome, storeHome)) {
      return 'busy'
    }
    // Windows never renames a folder with a file open inside, the held coordination file
    // included. Once it's let go, a Codex opening any file there fails the rename instead.
    if (process.platform === 'win32' ? !(await hold.releaseFirst()) : !hold.stillHeld()) {
      return 'busy'
    }
    try {
      await move()
    } catch (error) {
      if (isStartingCodexError(error)) {
        return 'busy'
      }
      throw error
    }
    return 'moved'
  } finally {
    await hold.release()
  }
}

export type ThreadLockFoldersHold = {
  stillHeld: () => boolean
  /** Killing the helper also lets go, so `killAfterMs` bounds the release. */
  release: (killAfterMs?: number) => Promise<void>
}

/**
 * Holds Codex's coordination in every folder, after deleting free thread locks there as Codex does.
 * No Codex can take a thread lock while it lasts, so any thread lock file left in a folder is held,
 * or was let go since; callers check each thread's file themselves. Null when it can't be taken.
 */
export async function holdThreadLockFolders(
  locksDirs: string[],
  /** Gets the helper's PID: killing it lets go of everything it holds. */
  onSpawn?: (pid: number) => void,
  /** Only these threads' locks are swept (all when empty), so other threads' are never tried. */
  sweepIds: readonly string[] = []
): Promise<ThreadLockFoldersHold | null> {
  // '-' matches no thread lock, so the helper counts none as held.
  const hold = await startCodexThreadLockProbe(locksDirs, true, ['-'], onSpawn, sweepIds)
  return hold && 'release' in hold && hold.stillHeld() ? hold : null
}

// A Codex that started meanwhile: a file it opened (Windows) or the folder it recreated mid-swap.
function isStartingCodexError(error: unknown): boolean {
  if (error instanceof DirectoryLinkError) {
    return error.code === 'link-failed'
  }
  const code = (error as NodeJS.ErrnoException | null)?.code
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')
}

// A thread lock only guards a writer while some process holds it: Codex leaves the file behind
// after a crash, and whenever releasing it finds coordination contended, so its mere presence
// proves nothing. A folder that's missing, or a link (its target is swept on its own), has none.
export async function holdsThreadLock(locks: string): Promise<boolean> {
  const folder = await lstatIfPresent(locks)
  return !folder || folder.isSymbolicLink() ? false : sweepCodexThreadLocks(locks)
}

/** Any thread lock file at all, held or not (an unreadable folder may hold one). */
export async function keepsThreadLock(locks: string): Promise<boolean> {
  const names = await readdir(locks).catch((error: unknown) =>
    isDefinitiveAbsence(error) ? [] : null
  )
  return names === null || names.some((name) => probeScripts.THREAD_LOCK_NAME.test(name))
}

// A thread lock in both folders as different files can't merge: the account's may have been taken
// since the sweep, and dropping either name would let a second writer lock the other.
async function hasThreadLockConflict(accountHome: string, storeHome: string): Promise<boolean> {
  for (const name of await readdir(join(accountHome, WRITER_LOCKS)).catch(() => [])) {
    if (name === probeScripts.COORDINATION_LOCK) {
      continue
    }
    const [mine, theirs] = await Promise.all([
      lstatIfPresent(join(accountHome, WRITER_LOCKS, name)),
      lstatIfPresent(join(storeHome, WRITER_LOCKS, name))
    ])
    if (mine && theirs && (mine.dev !== theirs.dev || mine.ino !== theirs.ino)) {
      return true
    }
  }
  return false
}
