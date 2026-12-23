import { createInterface } from 'node:readline'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'

const PROBE_TIMEOUT_MS = 10_000

// `unavailable`: no helper program could start (no perl, no flock(1), no PowerShell).
type ProbeAnswer = 'held' | 'idle' | 'unknown' | 'unavailable'
export type LockHold =
  | { answer: ProbeAnswer }
  | {
      answer: 'ready'
      stillHeld: () => boolean
      releaseFirst: () => Promise<boolean>
      historyLink: (operation: 'publish' | 'commit', name: string) => Promise<void>
      stagePath: string
      release: (killAfterMs?: number) => Promise<void>
    }

// `no-flock`: the sh helper found no flock(1) to run.
const HELPER_ANSWERS = new Set([
  'held',
  'idle',
  'unknown',
  'ready',
  'released',
  'published',
  'committed',
  'refused',
  'no-flock'
])

export type ProbeSpec = { program: string; args: string[]; env?: NodeJS.ProcessEnv; stdin?: string }

// A missing or unrunnable program; any other spawn error (EAGAIN, EMFILE) may pass, so stays busy.
function isMissingProgram(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'EACCES'
}

export async function runProbe(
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
    const command = async (line: string, expected: string) => {
      if (!stillHeld()) {
        return false
      }
      child.stdin.write(`${line}\n`)
      const ack = setTimeout(() => {
        timedOut = true
        void stop()
      }, PROBE_TIMEOUT_MS)
      ack.unref?.()
      try {
        return (await nextLine()) === expected && stillHeld()
      } finally {
        clearTimeout(ack)
      }
    }
    return {
      answer,
      stillHeld,
      stagePath: spec.env?.ORCA_HISTORY_STAGE ?? '',
      releaseFirst: () => command('first', 'released'),
      historyLink: async (operation, name) => {
        if (name !== 'sessions' && name !== 'archived_sessions') {
          throw new Error('Unexpected history directory')
        }
        if (
          !(await command(
            `${operation} ${name}`,
            operation === 'publish' ? 'published' : 'committed'
          ))
        ) {
          throw new Error(`Could not ${operation} the Codex history link`)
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
