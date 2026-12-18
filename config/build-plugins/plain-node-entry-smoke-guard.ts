import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import {
  INHERITED_ORCA_IDENTITY_ENV_KEYS,
  INHERITED_ORCA_TEAM_ENV_KEYS
} from '../../src/main/ipc/pty/host-env/inherited-orca-identity-env'
import {
  GLIBC_TUNABLES_ENV,
  HOST_MALLOC_TUNABLES,
  HOST_MALLOC_TUNABLES_ENV
} from '../../src/main/memory/host-malloc-tunables'

// Owned by the argv parser in src/main/daemon/launch/daemon-command-arguments.ts — keep in sync.
const DAEMON_USAGE_PREFIX = 'Usage: daemon-entry'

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
function runNodeSmokeProcess(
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

// Smoke proves plain-Node graph resolution; static scan catches Electron leaks because dev node_modules can make require("electron") succeed.
export async function smokeLoadDaemonEntry(
  outputDir: string,
  timings: SmokeTimings
): Promise<void> {
  const entryPath = join(outputDir, 'daemon-entry.js')
  const result = await runNodeSmokeProcess([entryPath], timings)
  if (result.error) {
    throw new Error(
      `[plain-node-entry-guard] could not smoke-load daemon-entry.js under plain Node: ` +
        `${result.error.message}`
    )
  }
  // Almost always means the daemon stopped rejecting an empty argv and started listening instead.
  if (result.timedOut) {
    throw new Error(
      `[plain-node-entry-guard] daemon-entry.js did not exit within ${timings.timeoutMs}ms on an ` +
        `empty argv under plain Node, so the smoke killed it.`
    )
  }
  if (result.signal) {
    throw new Error(
      `[plain-node-entry-guard] daemon-entry.js was killed by ${result.signal} under plain Node.`
    )
  }
  const stderr = result.stderr
  if (/Cannot find module|MODULE_NOT_FOUND/.test(stderr)) {
    throw new Error(
      `[plain-node-entry-guard] daemon-entry.js failed to load under plain Node:\n${stderr}`
    )
  }
  if (result.status === 0 || !stderr.includes(DAEMON_USAGE_PREFIX)) {
    throw new Error(
      `[plain-node-entry-guard] daemon-entry.js did not reject an empty argv under plain Node ` +
        `(expected a non-zero exit and the "${DAEMON_USAGE_PREFIX}" error, got exit ` +
        `${result.status}). stderr:\n${stderr}`
    )
  }
}

export function createCliPreservedEnvSentinels(): Record<string, string> {
  const sentinels: Record<string, string> = {}
  for (const key of [...INHERITED_ORCA_IDENTITY_ENV_KEYS, ...INHERITED_ORCA_TEAM_ENV_KEYS]) {
    sentinels[key] = `orca-cli-smoke-sentinel:${key}`
  }
  // Exact launch value so claimHostMallocTunables would delete both keys if it ever ran on import.
  sentinels[GLIBC_TUNABLES_ENV] = HOST_MALLOC_TUNABLES
  sentinels[HOST_MALLOC_TUNABLES_ENV] = HOST_MALLOC_TUNABLES
  return sentinels
}

const CLI_ENV_SMOKE_SCRIPT = String.raw`
const { writeSync } = require('node:fs')
const { file, name, keys, expected, completion } = JSON.parse(process.argv[1])
const realExit = process.exit
function fail(message) {
  process.off('exit', finish)
  writeSync(2, message + '\n')
  realExit(1)
}
process.exit = (code) => fail('CLI_ENV_FORCED_EXIT ' + name + ' ' + code)
function verifyEnv() {
  for (const key of keys) {
    if (process.env[key] !== expected[key]) {
      fail('CLI_ENV_MUTATED ' + name + ' ' + key)
    }
  }
}
function finish() {
  verifyEnv()
  writeSync(1, '\n' + completion + '\n')
}
require(file)
verifyEnv()
process.nextTick(verifyEnv)
queueMicrotask(verifyEnv)
setImmediate(verifyEnv)
process.on('beforeExit', () => {
  verifyEnv()
  // A drain can schedule more work and install more exit listeners.
  queueMicrotask(() => {
    process.off('exit', finish)
    process.once('exit', finish)
  })
})
`

/** A fresh module cache per entry prevents earlier imports from masking a later mutation. */
export async function smokeLoadCliEntriesPreserveEnv(
  outputDir: string,
  entryNames: readonly string[],
  timings: SmokeTimings
): Promise<void> {
  const sentinels = createCliPreservedEnvSentinels()
  const keys = Object.keys(sentinels)
  const baseEnv = { ...process.env }
  for (const key of Object.keys(baseEnv)) {
    if (Object.hasOwn(sentinels, key.toUpperCase())) {
      delete baseEnv[key]
    }
  }
  const fixtures = {
    inherited: sentinels,
    absent: {},
    user: { [GLIBC_TUNABLES_ENV]: 'glibc.malloc.trim_threshold=32768' }
  }
  for (const name of entryNames) {
    const file = resolve(outputDir, `${name}.js`)
    for (const [fixture, expected] of Object.entries(fixtures)) {
      const completion = `CLI_ENV_OK ${randomUUID()}`
      const payload = JSON.stringify({ file, name, keys, expected, completion })
      // Import-only probes must not launch children that outlive the guard.
      const args = ['--permission', '--allow-fs-read=*', '-e', CLI_ENV_SMOKE_SCRIPT, payload]
      const result = await runNodeSmokeProcess(args, timings, { ...baseEnv, ...expected })
      const label = `[plain-node-entry-guard] ${name}.js (${fixture}) under plain Node`
      if (result.error) {
        throw new Error(`${label} could not start: ${result.error.message}`)
      }
      if (result.timedOut) {
        throw new Error(`${label} did not exit within ${timings.timeoutMs}ms.`)
      }
      if (result.signal) {
        throw new Error(`${label} was killed by ${result.signal}.`)
      }
      if (result.status !== 0 || !result.stdout.includes(`\n${completion}\n`)) {
        throw new Error(
          `${label} failed to complete the environment check (exit ${result.status}).\n${result.stderr}`
        )
      }
    }
  }
}
