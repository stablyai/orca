// Snapshot before startup seeding mutates process.env so login shells and relaunches inherit the launcher PATH.

type LaunchPathSnapshot = {
  key: string
  value: string
}

type CapturedLaunchPath = {
  key: string
  value: string | null
}

function readProcessLaunchPath(): CapturedLaunchPath {
  const key = process.platform === 'win32' && process.env.Path !== undefined ? 'Path' : 'PATH'
  return { key, value: process.env[key] ?? null }
}

function isLaunchPathKey(name: string, key: string): boolean {
  return process.platform === 'win32' ? name.toLowerCase() === key.toLowerCase() : name === key
}

function applyLaunchPath(env: NodeJS.ProcessEnv, key: string, value: string | null): void {
  if (value === null) {
    return
  }
  // Windows env names ignore case; remove alternate spellings from this plain object.
  for (const name of Object.keys(env)) {
    if (name !== key && isLaunchPathKey(name, key)) {
      delete env[name]
    }
  }
  env[key] = value
}

const LAUNCH_PATH = readProcessLaunchPath()

/** Anchor pre-seeding capture before startup mutates process.env.PATH. */
export function captureLaunchPath(): LaunchPathSnapshot | null {
  return getLaunchPath()
}

/** Return the PATH Orca inherited from its launcher before startup seeding or shell hydration. */
export function getLaunchPath(): LaunchPathSnapshot | null {
  return LAUNCH_PATH.value === null ? null : { key: LAUNCH_PATH.key, value: LAUNCH_PATH.value }
}

/** Copy `env` with Orca's launch PATH, so profiles add their entries to a clean PATH, not Orca's merged one. */
export function withLaunchPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env }
  applyLaunchPath(next, LAUNCH_PATH.key, LAUNCH_PATH.value)
  return next
}

/** Run a synchronous launcher without passing Orca's seeded PATH to its child. */
export function runWithLaunchPath<T>(action: () => T): T {
  if (LAUNCH_PATH.value === null) {
    return action()
  }
  const previous = Object.entries(process.env).filter(([name]) =>
    isLaunchPathKey(name, LAUNCH_PATH.key)
  )
  applyLaunchPath(process.env, LAUNCH_PATH.key, LAUNCH_PATH.value)
  try {
    return action()
  } finally {
    for (const name of Object.keys(process.env)) {
      if (isLaunchPathKey(name, LAUNCH_PATH.key)) {
        delete process.env[name]
      }
    }
    for (const [name, previousValue] of previous) {
      process.env[name] = previousValue
    }
  }
}
