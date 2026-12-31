import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLI_INVOCATIONS } from './cli-entry-env-invocations.mts'
import { runNodeSmokeProcess, type SmokeTimings } from './plain-node-smoke-process'
import {
  INHERITED_ORCA_IDENTITY_ENV_KEYS,
  INHERITED_ORCA_TEAM_ENV_KEYS
} from '../../src/main/pty/host-env/inherited-orca-identity-env'
import {
  GLIBC_TUNABLES_ENV,
  HOST_MALLOC_TUNABLES,
  HOST_MALLOC_TUNABLES_ENV
} from '../../src/main/memory/host-malloc-tunables'

// Owned by the argv parser in src/main/daemon/launch/daemon-command-arguments.ts — keep in sync.
const DAEMON_USAGE_PREFIX = 'Usage: daemon-entry'

export { DEFAULT_SMOKE_TIMINGS, type SmokeTimings } from './plain-node-smoke-process'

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
const { file, name, keys, expected, completion, invocations, dir } = JSON.parse(process.argv[1])
const realExit = process.exit
function fail(message) {
  writeSync(2, message + '\n')
  realExit(1)
}
process.exit = (code) => fail('CLI_ENV_FORCED_EXIT ' + name + ' ' + code)
let mutation
function record(key) {
  if (typeof key !== 'string') return
  const canonical = process.platform === 'win32' ? key.toUpperCase() : key
  if (keys.includes(canonical)) mutation ??= canonical
}
const env = new Proxy(process.env, {
  set(target, key, value) {
    record(key)
    return Reflect.set(target, key, value)
  },
  deleteProperty(target, key) {
    record(key)
    return Reflect.deleteProperty(target, key)
  },
  defineProperty(target, key, descriptor) {
    record(key)
    return Reflect.defineProperty(target, key, descriptor)
  }
})
Object.defineProperty(process, 'env', {
  configurable: false,
  get() { return env },
  set() { mutation ??= 'process.env' }
})
function verifyEnv() {
  const key = mutation ?? keys.find(key => process.env[key] !== expected[key])
  if (key) fail('CLI_ENV_MUTATED ' + name + ' ' + key)
}
let complete = false
let drained = false
const emit = process.emit
// Even an async beforeExit listener can register more exit listeners after the last drain.
process.emit = function (event, ...args) {
  const result = emit.call(this, event, ...args)
  if (event === 'beforeExit') {
    verifyEnv()
    drained = true
  }
  if (event === 'exit' && drained && complete && args[0] === 0) {
    verifyEnv()
    writeSync(1, '\n' + completion + '\n')
  }
  return result
}
async function probe() {
  const entry = require(file)
  verifyEnv()
  if (invocations) {
    await require(invocations).CLI_INVOCATIONS[name](entry, dir)
    verifyEnv()
  }
  complete = true
}
probe().catch(error => fail(require('node:util').inspect(error)))
`

export type CliSmokeRequest = {
  outputDir: string
  entryNames: readonly string[]
  invocationNames: string[]
  fixtures: Record<string, Record<string, string>>
  keys: string[]
  timings: SmokeTimings
  concurrency: number
  script: string
}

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
  const user = { [GLIBC_TUNABLES_ENV]: 'glibc.malloc.trim_threshold=32768' }
  const terminal = {
    ORCA_PANE_KEY: sentinels.ORCA_PANE_KEY,
    ORCA_TERMINAL_HANDLE: sentinels.ORCA_TERMINAL_HANDLE
  }
  // Six environments cost ~100 CPU seconds; local builds keep the strictest and CI proves the rest.
  const everyEnvironment = Boolean(process.env.CI || process.env.ORCA_BUILD_IDENTITY)
  const allFixtures = {
    inherited: sentinels,
    absent: {},
    user: { ...user, ORCA_AGENT_TEAMS_SHIM_BIN: sentinels.ORCA_AGENT_TEAMS_SHIM_BIN },
    terminal,
    pane: {
      ...terminal,
      ORCA_AGENT_SESSION_ID: sentinels.ORCA_AGENT_SESSION_ID,
      ORCA_AGENT_TEAMS_SHIM_BIN: sentinels.ORCA_AGENT_TEAMS_SHIM_BIN
    },
    mismatch: { ...user, [HOST_MALLOC_TUNABLES_ENV]: HOST_MALLOC_TUNABLES }
  }
  const fixtures: Record<string, Record<string, string>> = everyEnvironment
    ? allFixtures
    : { inherited: allFixtures.inherited }
  // Forking each probe from the memory-heavy bundler serializes seconds of process startup on Linux.
  const pool = fileURLToPath(new URL('./cli-entry-env-smoke-pool.mts', import.meta.url))
  const concurrency = Math.min(12, availableParallelism())
  const invocationNames = entryNames.filter((name) => Object.hasOwn(CLI_INVOCATIONS, name))
  // An invocation probe imports the entry and checks the environment before it calls anything.
  const importNames = everyEnvironment
    ? entryNames
    : entryNames.filter((name) => !invocationNames.includes(name))
  const request: CliSmokeRequest = {
    outputDir,
    entryNames: importNames,
    invocationNames,
    fixtures,
    keys,
    timings,
    concurrency,
    script: CLI_ENV_SMOKE_SCRIPT
  }
  const fixtureCount = Object.keys(fixtures).length
  const imports = importNames.length * fixtureCount
  const invocations = invocationNames.length * fixtureCount
  const batches = Math.ceil((imports + invocations) / concurrency)
  const result = await runNodeSmokeProcess(
    [pool, JSON.stringify(request)],
    {
      timeoutMs: 5000 + batches * (timings.timeoutMs + timings.killGraceMs),
      killGraceMs: timings.killGraceMs
    },
    baseEnv
  )
  if (result.error) {
    throw result.error
  }
  const coverage = `${imports} imports, ${invocations} invocations`
  if (
    result.timedOut ||
    result.status !== 0 ||
    !result.stdout.includes(`CLI_PROBES_COMPLETE ${coverage}\n`)
  ) {
    throw new Error(`[plain-node-entry-guard] CLI environment probes failed.\n${result.stderr}`)
  }
  console.log(`[plain-node-entry-guard] CLI environment OK — ${coverage}`)
}
