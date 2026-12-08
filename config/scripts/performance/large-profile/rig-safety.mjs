// Sandbox isolation and safe-reset guards for the large-profile generator and perf rig.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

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
const STRIPPED_ENV_PREFIXES = [
  'ORCA_',
  'ANTHROPIC_',
  'OPENAI_',
  'GEMINI_',
  'GOOGLE_',
  'CLAUDE_',
  'CODEX_',
  'AZURE_OPENAI_',
  'OPENROUTER_',
  'BEDROCK_',
  'VERTEX_',
  'MISTRAL_',
  'GROQ_',
  'TOGETHER_',
  'PERPLEXITY_',
  'DEEPSEEK_',
  'XAI_',
  'COHERE_',
  'FIREWORKS_',
  'AWS_'
]
const FORBIDDEN_CREDENTIAL_PREFIXES = [
  'ANTHROPIC_',
  'OPENAI_',
  'GEMINI_',
  'GOOGLE_',
  'AZURE_OPENAI_',
  'OPENROUTER_',
  'BEDROCK_',
  'VERTEX_'
]
const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'HF_TOKEN',
  'HUGGING_FACE_HUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'LINEAR_API_KEY',
  'SENTRY_AUTH_TOKEN',
  'VERCEL_TOKEN'
])
const STRIPPED_ENV_KEYS = new Set([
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
  'XDG_STATE_HOME',
  ...FORBIDDEN_CREDENTIAL_KEYS
])
const STUBBED_TUI_AGENTS = [
  'claude',
  'claude-agent-teams',
  'codex',
  'gemini',
  'opencode',
  'opencode2',
  'pi',
  'omp',
  'qoder',
  'qoder-cn',
  'aider',
  'goose',
  'amp',
  'antigravity',
  'cline',
  'cursor',
  'droid',
  'copilot',
  'grok',
  'devin'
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

  for (const key of Object.keys(env ?? {})) {
    if (
      FORBIDDEN_CREDENTIAL_KEYS.has(key) ||
      FORBIDDEN_CREDENTIAL_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      throw new Error(`Unsafe rig env: credential variable ${key} must be stripped before launch.`)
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
        !STRIPPED_ENV_KEYS.has(key) &&
        !STRIPPED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
    )
  )
  const stubBinDir = path.join(isolatedHome, 'bin')
  const inheritedPath = inherited.PATH ?? process.env.PATH ?? ''
  const env = {
    ...inherited,
    PATH: inheritedPath ? `${stubBinDir}${path.delimiter}${inheritedPath}` : stubBinDir,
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
  writeAgentStubBinaries(env.HOME)
  return env
}

function shellQuotePosix(value) {
  return /^[a-zA-Z0-9_./:-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * Writes the signal-clean agent stub script and PATH shims into <sandboxHome>/bin so neither
 * agentCmdOverrides nor bare CLI lookups (e.g. cold-restore launchConfig) can invoke real CLIs.
 */
export function writeAgentStubBinaries(sandboxHome) {
  const binDir = path.join(path.resolve(sandboxHome), 'bin')
  fs.mkdirSync(binDir, { recursive: true })
  const stubPath = path.join(binDir, 'agent-stub.sh')
  const stubSource = [
    '#!/bin/sh',
    'case " $* " in',
    '  *" --version "*|*" -v "*|*" -V "*|*" --help "*|*" -h "*|" version ")',
    "    printf '0.0.0-rig-stub\\n'",
    '    exit 0',
    '    ;;',
    'esac',
    'if [ ! -t 0 ] && [ ! -t 1 ]; then',
    "  printf '0.0.0-rig-stub\\n'",
    '  exit 0',
    'fi',
    'child=""',
    'cleanup() {',
    '  [ -n "$child" ] && kill "$child" 2>/dev/null',
    '  exit 0',
    '}',
    'trap cleanup INT TERM HUP',
    'printf \'[rig-agent-stub] ready pid=%s args=%s\\n\' "$$" "$*"',
    'while :; do',
    '  sleep 60 &',
    '  child=$!',
    '  wait "$child"',
    'done',
    ''
  ].join('\n')
  fs.writeFileSync(stubPath, stubSource, { mode: 0o755 })
  fs.chmodSync(stubPath, 0o755)
  for (const agent of STUBBED_TUI_AGENTS) {
    const shimPath = path.join(binDir, agent)
    try {
      fs.rmSync(shimPath, { force: true })
      fs.symlinkSync(stubPath, shimPath)
    } catch {}
  }
  return { binDir, stubPath }
}

function findProfileStateDbs(userDataDir) {
  const dbs = []
  const rootDb = path.join(userDataDir, 'profile-state.db')
  if (fs.existsSync(rootDb)) {
    dbs.push(rootDb)
  }
  const profilesDir = path.join(userDataDir, 'profiles')
  if (fs.existsSync(profilesDir)) {
    for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const dbPath = path.join(profilesDir, entry.name, 'profile-state.db')
      if (fs.existsSync(dbPath)) {
        dbs.push(dbPath)
      }
    }
  }
  return dbs
}

/**
 * Installs a local signal-clean agent stub script in sandboxHome and overrides settings.agentCmdOverrides
 * in the cloned profile copy (both orca-data.json and profile-state.db) so rig runs never launch real agent CLIs.
 */
export function installAgentStubOverrides(userDataDir, sandboxHome) {
  const { stubPath } = writeAgentStubBinaries(sandboxHome)
  const stubCommand = shellQuotePosix(stubPath)
  const overrides = Object.fromEntries(STUBBED_TUI_AGENTS.map((agent) => [agent, stubCommand]))

  const patchedDbs = []
  for (const dbPath of findProfileStateDbs(userDataDir)) {
    const db = new DatabaseSync(dbPath)
    try {
      const hasTable = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'profile_state_documents'"
        )
        .get()
      if (!hasTable) {
        continue
      }
      const row = db
        .prepare(
          "SELECT payload, domain_version, revision FROM profile_state_documents WHERE domain = 'settings'"
        )
        .get()
      const currentSettings = row?.payload ? JSON.parse(row.payload) : {}
      const nextSettings = {
        ...(currentSettings && typeof currentSettings === 'object' ? currentSettings : {}),
        agentCmdOverrides: {
          ...currentSettings?.agentCmdOverrides,
          ...overrides
        }
      }
      const nextPayload = JSON.stringify(nextSettings)
      const contentHash = crypto.createHash('sha256').update(nextPayload, 'utf8').digest('hex')
      const now = Date.now()
      if (row) {
        db.prepare(
          "UPDATE profile_state_documents SET payload = ?, updated_at = ?, content_hash = ? WHERE domain = 'settings'"
        ).run(nextPayload, now, contentHash)
      } else {
        const revRow = db
          .prepare("SELECT value FROM profile_state_meta WHERE key = 'revision'")
          .get()
        const rev = Math.max(1, Number.parseInt(String(revRow?.value ?? '1'), 10) || 1)
        db.prepare(
          `INSERT INTO profile_state_documents (domain, payload, domain_version, revision, updated_at, content_hash)
           VALUES ('settings', ?, 1, ?, ?, ?)`
        ).run(nextPayload, rev, now, contentHash)
      }
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      patchedDbs.push(dbPath)
    } finally {
      db.close()
    }
  }

  // Only patch root orca-data.json when no authoritative profile-state.db exists; editing
  // profiles/*/orca-data.json alongside SQLite invalidates legacy_json_acceptance.
  let patchedJson = false
  if (patchedDbs.length === 0) {
    const dataJsonPath = path.join(userDataDir, 'orca-data.json')
    if (fs.existsSync(dataJsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(dataJsonPath, 'utf8'))
      const prevSettings =
        parsed && typeof parsed.settings === 'object' && parsed.settings !== null
          ? parsed.settings
          : {}
      parsed.settings = {
        ...prevSettings,
        agentCmdOverrides: { ...prevSettings.agentCmdOverrides, ...overrides }
      }
      fs.writeFileSync(dataJsonPath, JSON.stringify(parsed))
      patchedJson = true
    }
  }

  return { stubPath, stubCommand, overrides, patchedJson, patchedDbs }
}
