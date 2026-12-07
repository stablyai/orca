// Sandbox isolation and safe-reset guards for the large-profile generator and perf rig.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..')
const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32'
const SANDBOX_HOME_SUBDIRS = [
  '.config',
  '.cache',
  '.local/share',
  '.local/state',
  '.claude',
  '.codex'
]

function canonicalizePath(targetPath) {
  const resolved = path.resolve(targetPath)
  if (fs.existsSync(resolved)) {
    try {
      return fs.realpathSync(resolved)
    } catch {
      return resolved
    }
  }
  const trailing = []
  let cursor = resolved
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) {
      return resolved
    }
    trailing.unshift(path.basename(cursor))
    cursor = parent
  }
  try {
    return path.join(fs.realpathSync(cursor), ...trailing)
  } catch {
    return resolved
  }
}

function normalizeForCompare(p) {
  const canonical = canonicalizePath(p)
  return CASE_INSENSITIVE_FS ? canonical.toLowerCase() : canonical
}

function isSameOrInside(candidate, base) {
  const rel = path.relative(normalizeForCompare(base), normalizeForCompare(candidate))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function defaultRealHomes() {
  const homes = new Set()
  try {
    const h = os.homedir()
    if (h) {
      homes.add(h)
    }
  } catch {}
  try {
    const h = os.userInfo().homedir
    if (h) {
      homes.add(h)
    }
  } catch {}
  return [...homes]
}

function realProtectedSubdirs(realHome) {
  return [
    path.join(realHome, '.orca'),
    path.join(realHome, '.orca', 'agent-hooks'),
    path.join(realHome, '.claude'),
    path.join(realHome, '.codex'),
    path.join(realHome, '.config'),
    path.join(realHome, '.local'),
    ...(process.platform === 'darwin'
      ? [path.join(realHome, 'Library', 'Application Support', 'Orca')]
      : [])
  ]
}

/** Generates a per-run temporary directory path so concurrent runs never collide. */
export function makePerRunTempDir(prefix) {
  const nonce = crypto.randomBytes(3).toString('hex')
  return path.join(os.tmpdir(), `${prefix}-${process.pid}-${Date.now()}-${nonce}`)
}

/**
 * Fails fast if the launch environment would touch the real user's HOME, ~/.orca/agent-hooks,
 * ~/.claude, ~/.codex, XDG config/data, or real Orca profile.
 */
export function assertIsolatedAppEnv(env, { realHomes = defaultRealHomes() } = {}) {
  const requiredKeys = [
    'HOME',
    'USERPROFILE',
    'ORCA_E2E_HOME_DIR',
    'ORCA_DEV_USER_DATA_PATH',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME'
  ]
  for (const key of requiredKeys) {
    const value = env?.[key]
    if (typeof value !== 'string' || value.trim().length === 0 || !path.isAbsolute(value)) {
      throw new Error(
        `Unsafe rig env: ${key} must be an absolute sandbox path (got ${JSON.stringify(value)}).`
      )
    }
  }

  const homeKeys = ['HOME', 'USERPROFILE', 'ORCA_E2E_HOME_DIR', 'ORCA_DEV_USER_DATA_PATH']
  const pathChecks = [
    ['HOME/.orca/agent-hooks', path.join(env.HOME, '.orca', 'agent-hooks')],
    ['HOME/.claude', path.join(env.HOME, '.claude')],
    ['HOME/.codex', path.join(env.HOME, '.codex')],
    ['USERPROFILE/.orca/agent-hooks', path.join(env.USERPROFILE, '.orca', 'agent-hooks')],
    ['CLAUDE_CONFIG_DIR', env.CLAUDE_CONFIG_DIR],
    ['CODEX_HOME', env.CODEX_HOME],
    ['XDG_CONFIG_HOME', env.XDG_CONFIG_HOME],
    ['XDG_DATA_HOME', env.XDG_DATA_HOME],
    ['ORCA_DEV_USER_DATA_PATH', env.ORCA_DEV_USER_DATA_PATH]
  ]

  for (const realHome of realHomes) {
    for (const key of homeKeys) {
      if (normalizeForCompare(env[key]) === normalizeForCompare(realHome)) {
        throw new Error(
          `Unsafe rig env: ${key} (${env[key]}) resolves to real user HOME (${realHome}).`
        )
      }
    }
    const protectedDirs = realProtectedSubdirs(realHome)
    for (const [label, target] of pathChecks) {
      for (const forbidden of protectedDirs) {
        if (isSameOrInside(target, forbidden)) {
          throw new Error(
            `Unsafe rig env: ${label} (${target}) would touch real user path (${forbidden}).`
          )
        }
      }
    }
  }
}

/**
 * Validates that a directory is safe to recursively delete/reset: never a protected root or real
 * user path, never a symlink/file, and if non-empty must carry one of the generator's markers.
 */
export function assertSafeGeneratedDir(
  dirPath,
  markerFileNames,
  { label = 'output', realHomes = defaultRealHomes() } = {}
) {
  if (typeof dirPath !== 'string' || dirPath.trim().length === 0) {
    throw new Error(`Refusing to reset empty ${label} directory path.`)
  }
  const resolved = path.resolve(dirPath)
  const canonical = canonicalizePath(resolved)
  const forbiddenExact = [
    path.parse(canonical).root,
    os.tmpdir(),
    process.cwd(),
    REPO_ROOT,
    ...realHomes
  ]
  for (const root of forbiddenExact) {
    if (normalizeForCompare(canonical) === normalizeForCompare(root)) {
      throw new Error(`Refusing to delete protected ${label} directory: ${resolved}`)
    }
  }
  for (const realHome of realHomes) {
    for (const protectedDir of realProtectedSubdirs(realHome)) {
      if (isSameOrInside(canonical, protectedDir)) {
        throw new Error(
          `Refusing to delete ${label} directory inside real user path (${protectedDir}): ${resolved}`
        )
      }
    }
  }

  if (fs.existsSync(resolved)) {
    const stat = fs.lstatSync(resolved)
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing to delete ${label} path that is not a real directory: ${resolved}`)
    }
    const entries = fs.readdirSync(resolved)
    if (entries.length > 0) {
      const hasMarker = markerFileNames.some((name) => {
        const candidate = path.join(resolved, name)
        return fs.existsSync(candidate) && fs.lstatSync(candidate).isFile()
      })
      if (!hasMarker) {
        throw new Error(
          `Refusing to recursively delete non-empty ${label} directory "${resolved}" without marker (${markerFileNames.join(' or ')}).`
        )
      }
    }
  }
  return resolved
}

/**
 * Safely deletes and recreates a generator-owned directory only when it does not exist,
 * is empty, or contains one of the generator's marker/receipt files.
 */
export function safeResetGeneratedDir(
  dirPath,
  markerFileNames,
  { label = 'output', realHomes = defaultRealHomes() } = {}
) {
  const resolved = assertSafeGeneratedDir(dirPath, markerFileNames, { label, realHomes })
  if (fs.existsSync(resolved)) {
    fs.rmSync(resolved, { recursive: true, force: true })
  }
  fs.mkdirSync(resolved, { recursive: true })
  const primaryMarker = markerFileNames[0]
  if (primaryMarker) {
    fs.writeFileSync(
      path.join(resolved, primaryMarker),
      `${JSON.stringify({ marker: label, createdAt: new Date().toISOString(), pid: process.pid })}\n`
    )
  }
}

export function buildIsolatedAppEnv(userDataDir, extraEnv = {}, { sandboxHome, realHomes } = {}) {
  const resolvedUserDataDir = path.resolve(userDataDir)
  const isolatedHome = path.resolve(sandboxHome ?? path.join(resolvedUserDataDir, '.sandbox-home'))
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith('ORCA_') &&
        ![
          'ELECTRON_RUN_AS_NODE',
          'NODE_OPTIONS',
          'ZDOTDIR',
          'BASH_ENV',
          'ENV',
          'HOME',
          'USERPROFILE',
          'CODEX_HOME',
          'CLAUDE_CONFIG_DIR',
          'XDG_CONFIG_HOME',
          'XDG_CACHE_HOME',
          'XDG_DATA_HOME',
          'XDG_STATE_HOME'
        ].includes(key)
    )
  )
  const env = {
    ...inherited,
    NODE_ENV: 'development',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_DISABLE_MACOS_LOGIN_SHELL: '1',
    ORCA_LAYOUT_OWNER: 'main',
    ORCA_DEV_USER_DATA_PATH: resolvedUserDataDir,
    ORCA_E2E_HOME_DIR: isolatedHome,
    ORCA_DAEMON_MAX_HOST_TERMINALS: '2048',
    ORCA_STARTUP_DIAGNOSTICS: '1',
    HOME: isolatedHome,
    USERPROFILE: isolatedHome,
    XDG_CONFIG_HOME: path.join(isolatedHome, '.config'),
    XDG_CACHE_HOME: path.join(isolatedHome, '.cache'),
    XDG_DATA_HOME: path.join(isolatedHome, '.local', 'share'),
    XDG_STATE_HOME: path.join(isolatedHome, '.local', 'state'),
    CLAUDE_CONFIG_DIR: path.join(isolatedHome, '.claude'),
    CODEX_HOME: path.join(isolatedHome, '.codex'),
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    ...extraEnv
  }
  assertIsolatedAppEnv(env, { realHomes })
  return env
}

export function prepareIsolatedAppEnv(userDataDir, extraEnv = {}, { sandboxHome } = {}) {
  const env = buildIsolatedAppEnv(userDataDir, extraEnv, { sandboxHome })
  for (const subdir of SANDBOX_HOME_SUBDIRS) {
    fs.mkdirSync(path.join(env.HOME, subdir), { recursive: true })
  }
  return env
}
