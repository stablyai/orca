import { spawn } from 'node:child_process'
import { join } from 'node:path'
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

// Bound the wait for stderr to flush after exit; a grandchild inheriting stdio
// can hold the pipes open long after the child is gone.
const SMOKE_STDERR_DRAIN_MS = 250

type SmokeResult = {
  status: number | null
  signal: NodeJS.Signals | null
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
      ...(env ? { env } : {}),
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    let timedOut = false
    let settled = false
    let forceKillTimer: NodeJS.Timeout | undefined
    let drainTimer: NodeJS.Timeout | undefined

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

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
      resolve({ status, signal, stderr, error, timedOut })
    }

    child.on('error', (error: Error) => finish(null, null, error))
    // 'close' gives the full stderr; 'exit' is the fallback so a held-open pipe
    // cannot outlast the process itself.
    child.on('close', (status, signal) => finish(status, signal))
    child.on('exit', (status, signal) => {
      drainTimer = setTimeout(() => finish(status, signal), SMOKE_STDERR_DRAIN_MS)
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

const CLI_ENV_SMOKE_SCRIPT = `
const path = require('node:path');
const payload = JSON.parse(process.argv[1]);
const { outputDir, entryNames, sentinels } = payload;
const sentinelEntries = Object.entries(sentinels);
for (const entryName of entryNames) {
  const entryPath = path.resolve(outputDir, entryName + '.js');
  try {
    require(entryPath);
  } catch (error) {
    process.stderr.write(
      'CLI_LOAD_ERROR ' + entryName + ': ' + (error && error.stack ? error.stack : String(error)) + '\\n'
    );
    process.exit(2);
  }
  for (const [key, expected] of sentinelEntries) {
    if (process.env[key] !== expected) {
      process.stderr.write(
        'CLI_ENV_MUTATED ' + entryName + ' ' + key + ' expected=' + JSON.stringify(expected) +
          ' actual=' + JSON.stringify(process.env[key]) + '\\n'
      );
      process.exit(3);
    }
  }
}
process.exit(0);
`

/** Loads every built CLI main entry in plain Node and asserts no import-time env scrubbing occurs (#71704). */
export async function smokeLoadCliEntriesPreserveEnv(
  outputDir: string,
  entryNames: readonly string[],
  timings: SmokeTimings
): Promise<void> {
  if (entryNames.length === 0) {
    return
  }
  const sentinels = createCliPreservedEnvSentinels()
  const payload = JSON.stringify({ outputDir, entryNames, sentinels })
  const result = await runNodeSmokeProcess(['-e', CLI_ENV_SMOKE_SCRIPT, payload], timings, {
    ...process.env,
    ...sentinels
  })
  if (result.error) {
    throw new Error(
      `[plain-node-entry-guard] could not smoke-load built CLI entries under plain Node: ` +
        `${result.error.message}`
    )
  }
  if (result.timedOut) {
    throw new Error(
      `[plain-node-entry-guard] built CLI env-preservation smoke did not exit within ` +
        `${timings.timeoutMs}ms under plain Node.`
    )
  }
  if (result.signal) {
    throw new Error(
      `[plain-node-entry-guard] built CLI env-preservation smoke was killed by ${result.signal}.`
    )
  }
  if (result.status !== 0) {
    throw new Error(
      `[plain-node-entry-guard] built CLI entry load/env-preservation check failed ` +
        `(exit ${result.status}). A shared chunk imported by the CLI must not fail to load or ` +
        `delete/mutate inherited Orca identity or malloc tunable env vars at import time (#71704):\n` +
        `${result.stderr}`
    )
  }
}
