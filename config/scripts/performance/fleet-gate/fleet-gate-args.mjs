// Command-line options for the fleet gate, validated before anything is built.
import path from 'node:path'
import { SCENARIOS } from './fleet-gate-scenarios.mjs'

// Packaged builds don't expose the store the gate seeds, drives and probes through.
function packagedAppUnsupported() {
  throw new Error(
    'packaged apps are not supported: pass the release tags (--old v1.4.262 --new <candidate>); the gate rebuilds them from source in e2e mode'
  )
}

// Judged on NEW alone, outside the alternating OLD/NEW windows.
export const NEW_ONLY_SCENARIOS = ['burst', 'chat-memory', 'app-memory-soak']
const VALID_MODES = new Set(['main', 'backend'])

function parseMode(flag, value) {
  if (!VALID_MODES.has(value)) {
    throw new Error(`${flag} must be main or backend`)
  }
  return value
}

export function parseArgs(argv) {
  const options = {
    old: null,
    new: 'HEAD',
    oldMode: null,
    newMode: null,
    floors: null,
    writeFloors: null,
    seed: process.env.ORCA_FLEET_SEED_DIR ?? null,
    runs: null,
    settleMs: 120_000,
    windowMs: 30_000,
    idleWindowMs: 60_000,
    chatSettleMs: 120_000,
    soakHours: 1,
    scenarios: null,
    force: false,
    pathsOnly: false,
    out: null
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const value = () => {
      index += 1
      // A following option is a missing value, not the value (`./--x` still names a path).
      if (argv[index] === undefined || argv[index].startsWith('--')) {
        throw new Error(`${arg} needs a value`)
      }
      return argv[index]
    }
    const setters = {
      '--old': () => (options.old = value()),
      '--new': () => (options.new = value()),
      '--old-mode': () => (options.oldMode = parseMode(arg, value())),
      '--new-mode': () => (options.newMode = parseMode(arg, value())),
      '--floors': () => (options.floors = path.resolve(value())),
      '--write-floors': () => (options.writeFloors = path.resolve(value())),
      '--seed': () => (options.seed = path.resolve(value())),
      '--runs': () => (options.runs = Number(value())),
      '--settle-ms': () => (options.settleMs = Number(value())),
      '--window-ms': () => (options.windowMs = Number(value())),
      '--idle-window-ms': () => (options.idleWindowMs = Number(value())),
      '--chat-settle-ms': () => (options.chatSettleMs = Number(value())),
      '--soak-hours': () => (options.soakHours = Number(value())),
      '--scenarios': () => (options.scenarios = value().split(',').filter(Boolean)),
      '--out': () => (options.out = path.resolve(value())),
      '--force': () => (options.force = true),
      '--paths-only': () => (options.pathsOnly = true),
      '--old-app': packagedAppUnsupported,
      '--new-app': packagedAppUnsupported,
      '--': () => {}
    }
    if (!Object.hasOwn(setters, arg)) {
      throw new Error(`unknown argument ${arg}`)
    }
    setters[arg]()
  }
  const hasModes = options.oldMode !== null || options.newMode !== null
  if (hasModes) {
    options.oldMode ??= 'main'
    options.newMode ??= 'main'
  }
  if ((options.floors || options.writeFloors) && !hasModes) {
    throw new Error('--floors and --write-floors require --old-mode or --new-mode')
  }
  if (options.writeFloors && (options.oldMode !== 'main' || options.newMode !== 'main')) {
    throw new Error('--write-floors requires --old-mode main --new-mode main')
  }
  options.runs ??= hasModes ? 4 : 2
  for (const [flag, ms] of [
    ['--settle-ms', options.settleMs],
    ['--window-ms', options.windowMs],
    ['--idle-window-ms', options.idleWindowMs],
    ['--chat-settle-ms', options.chatSettleMs]
  ]) {
    if (!Number.isFinite(ms) || ms < 1_000 || ms > 3_600_000) {
      throw new Error(`${flag} must be between 1000 and 3600000 ms`)
    }
  }
  if (!Number.isFinite(options.soakHours) || options.soakHours < 0.25 || options.soakHours > 12) {
    throw new Error('--soak-hours must be between 0.25 and 12')
  }
  const validRuns = hasModes
    ? Number.isInteger(options.runs) &&
      (options.runs === 1 || (options.runs >= 2 && options.runs % 2 === 0))
    : Number.isInteger(options.runs) && options.runs >= 2 && options.runs % 2 === 0
  if (!validRuns) {
    throw new Error(
      hasModes
        ? '--runs must be 1 or an even number of at least 2'
        : '--runs must be an even number of at least 2'
    )
  }
  if (options.scenarios?.length === 0) {
    throw new Error('--scenarios names no scenario')
  }
  for (const name of options.scenarios ?? []) {
    if (!Object.hasOwn(SCENARIOS, name) && !NEW_ONLY_SCENARIOS.includes(name)) {
      throw new Error(
        `unknown scenario ${String(name)}; known: ${[...Object.keys(SCENARIOS), ...NEW_ONLY_SCENARIOS].join(', ')}`
      )
    }
  }
  if (hasModes) {
    const unsupported = (options.scenarios ?? []).filter((name) =>
      NEW_ONLY_SCENARIOS.includes(name)
    )
    if (unsupported.length > 0) {
      throw new Error(
        `--old-mode/--new-mode only run paired scenarios; unsupported: ${unsupported.join(', ')}`
      )
    }
  }
  return options
}
