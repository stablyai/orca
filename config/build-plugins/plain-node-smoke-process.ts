import { spawn } from 'node:child_process'
import type { Readable } from 'node:stream'

export type SmokeTimings = {
  timeoutMs: number
  // daemon-entry traps SIGTERM and awaits a native shutdown, so the deadline
  // needs an uncatchable follow-up to stay a deadline.
  killGraceMs: number
}

export const DEFAULT_SMOKE_TIMINGS: SmokeTimings = { timeoutMs: 15_000, killGraceMs: 2_000 }

const SMOKE_DRAIN_MS = 250
const OUTPUT_LIMIT_BYTES = 16 * 1024

function captureTail(stream: Readable): () => string {
  let tail: Buffer = Buffer.alloc(0)
  stream.on('data', (chunk: Buffer) => {
    tail = Buffer.concat([tail, chunk]).subarray(-OUTPUT_LIMIT_BYTES)
  })
  return () => tail.toString('utf8')
}

type SmokeResult = {
  status: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  error?: Error
  timedOut: boolean
}

// spawnSync timeout waits after SIGTERM; trapped signals can hang builds, so escalate asynchronously to SIGKILL.
export function runNodeSmokeProcess(
  args: readonly string[],
  timings: SmokeTimings,
  env?: NodeJS.ProcessEnv
): Promise<SmokeResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...args], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const stdout = captureTail(child.stdout)
    const stderr = captureTail(child.stderr)
    let timedOut = false
    let settled = false
    let forceKillTimer: NodeJS.Timeout | undefined
    let drainTimer: NodeJS.Timeout | undefined

    const deadlineTimer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      forceKillTimer = setTimeout(() => child.kill('SIGKILL'), timings.killGraceMs)
    }, timings.timeoutMs)

    const finish = (status: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(deadlineTimer)
      clearTimeout(forceKillTimer)
      clearTimeout(drainTimer)
      // A descendant may still own either write end after the child exits.
      child.stdout.destroy()
      child.stderr.destroy()
      resolve({ status, signal, stdout: stdout(), stderr: stderr(), error, timedOut })
    }

    child.on('error', (error: Error) => finish(null, null, error))
    child.on('close', (status, signal) => finish(status, signal))
    child.on('exit', (status, signal) => {
      clearTimeout(deadlineTimer)
      clearTimeout(forceKillTimer)
      drainTimer = setTimeout(() => finish(status, signal), SMOKE_DRAIN_MS)
    })
  })
}
