import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { userInfo } from 'node:os'
import { posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach } from 'vitest'
import { SHARED_TOOL_PROCESS_SESSION_FILES } from '../../../../src/shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readEnvironmentVariable } from '../../../../src/shared/shell/launch/environment-overlay'
import { SKILL_INSTALL_PROVIDERS } from '../../../../src/shared/skills/installation/skill-install-providers'

// Reject in-process writes to real agent/app homes because trust/hook code resolves home at write time; spawned children are outside this guard.

type GuardState = { roots: string[]; violations: string[] }

const SKILL_HOME_ENTRIES = SKILL_INSTALL_PROVIDERS.flatMap((provider) =>
  provider.globalSegments ? [provider.globalSegments[0]] : []
)
const SESSION_FILE_HOME_ENTRIES = SHARED_TOOL_PROCESS_SESSION_FILES.map(
  (place) => place.defaultHome.split('/')[0]
)
const AGENT_HOME_ENTRIES = [
  ...new Set([
    '.orca',
    '.agents',
    '.codex',
    '.claude',
    '.openclaude',
    '.cursor',
    '.copilot',
    '.gemini',
    '.qoder',
    '.qoder-cn',
    '.qwen',
    '.codebuddy',
    '.factory',
    '.commandcode',
    '.grok',
    '.hermes',
    '.kimi-code',
    '.zcode',
    '.dsh',
    '.jcode',
    '.kiro',
    '.pi',
    '.omp',
    '.prime',
    '.opencode',
    '.mimocode',
    '.cline',
    '.openclaw',
    ...SKILL_HOME_ENTRIES,
    ...SESSION_FILE_HOME_ENTRIES
  ])
]
const XDG_CONFIG_APPS = ['orca', 'amp', 'devin', 'muse', 'opencode'] as const
const XDG_DATA_APPS = ['mimocode', 'opencode', 'devin'] as const
const MACOS_APP_SUPPORT_APPS = ['orca'] as const
const WINDOWS_ROAMING_APPS = ['orca', 'devin'] as const
const WINDOWS_LOCAL_APPS = ['hermes', 'Kiro-Cli'] as const
// Guard Claude file/temp prefixes beside .claude directory, not only inside it.
const AGENT_HOME_FILE_PREFIXES = ['.claude.json'] as const

const SKILL_HOME_ENV = SKILL_INSTALL_PROVIDERS.flatMap((provider) =>
  'homeEnv' in provider && provider.homeEnv ? [provider.homeEnv] : []
)
const SESSION_FILE_HOME_ENV = SHARED_TOOL_PROCESS_SESSION_FILES.map((place) => place.homeEnv)
// Capture live Orca/agent roots from terminal env before clearing inherited values.
const INHERITED_STATE_DIR_ENV = [
  ...new Set([
    'ORCA_USER_DATA_PATH',
    'ORCA_USER_DATA',
    'ORCA_USER_DATA_DIR',
    'ORCA_E2E_USER_DATA_DIR',
    'CODEX_HOME',
    'ORCA_CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'ORCA_CLAUDE_CONFIG_DIR',
    'OPENCLAUDE_CONFIG_DIR',
    'CODEBUDDY_CONFIG_DIR',
    'COPILOT_HOME',
    'CURSOR_CONFIG_DIR',
    'DEVIN_HOME',
    'DSH_HOME',
    'GROK_HOME',
    'HERMES_HOME',
    'JCODE_HOME',
    'KIMI_CODE_HOME',
    'KIRO_HOME',
    'MIMOCODE_HOME',
    'MIMOCODE_CONFIG_DIR',
    'ORCA_MIMOCODE_CONFIG_DIR',
    'OMP_CODING_AGENT_DIR',
    'ORCA_OMP_CODING_AGENT_DIR',
    'ORCA_OMP_SOURCE_AGENT_DIR',
    'OPENCODE_CONFIG_DIR',
    'ORCA_OPENCODE_CONFIG_DIR',
    'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
    'PI_CODING_AGENT_DIR',
    'ORCA_PI_CODING_AGENT_DIR',
    'ORCA_PI_SOURCE_AGENT_DIR',
    'PRIME_AGENT_CODING_AGENT_DIR',
    'ORCA_PRIME_AGENT_SOURCE_AGENT_DIR',
    'QODER_CONFIG_DIR',
    'QODERCN_CONFIG_DIR',
    'QWEN_HOME',
    'QWEN_CONFIG_DIR',
    'ZCODE_STORAGE_DIR',
    'ZCODE_DATA_BASE_DIR',
    'ANTIGRAVITY_APP_DATA_DIR',
    'CLINE_DIR',
    'CLINE_DATA_DIR',
    'CLINE_SESSION_DATA_DIR',
    'OPENCLAW_STATE_DIR',
    ...SKILL_HOME_ENV,
    ...SESSION_FILE_HOME_ENV
  ])
]
// Parent-home overrides whose agent folder sits one dot-directory below the env var's path.
const INHERITED_SUBDIR_STATE_ENV: readonly (readonly [envVar: string, subdir: string])[] = [
  ['FACTORY_HOME_OVERRIDE', '.factory'],
  ['QODER_CLI_HOME', '.qoder'],
  ['QODERCN_CLI_HOME', '.qoder-cn'],
  ['QWEN_CLI_HOME', '.qwen']
]
// Relative folder names resolved under the user's home (e.g. OMP's PI_CONFIG_DIR).
const INHERITED_HOME_SUBDIR_ENV = ['PI_CONFIG_DIR'] as const
// Explicit file-path overrides; guard both the file and sibling backup/temp writes.
const INHERITED_STATE_FILE_ENV = [
  'ZCODE_CLI_SETTINGS_FILE',
  'OPENCODE_CONFIG',
  'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE'
] as const
const INHERITED_STATE_ENV = [
  ...INHERITED_STATE_DIR_ENV,
  ...INHERITED_SUBDIR_STATE_ENV.map(([name]) => name),
  ...INHERITED_HOME_SUBDIR_ENV,
  ...INHERITED_STATE_FILE_ENV
]
// Why: an Orca terminal points this at the live app's CLI, which a test's child shell would run.
const INHERITED_LIVE_CLI_ENV = ['ORCA_CODEX_LAUNCH_PREFLIGHT']
// Real-agent opt-in suites intentionally use their own home and explicit switch.
const REAL_AGENT_SUITE_SWITCHES = [
  'ORCA_REAL_CLAUDE_SUPERVISED_STOP',
  'ORCA_CODEX_CONTRACT_BINARY',
  'ORCA_CODEX_TRUST_CONTRACT_BINARY',
  'ORCA_REPRO_CODEX_BINARY'
]
const realAgentSuiteOptedIn = () => REAL_AGENT_SUITE_SWITCHES.some((name) => process.env[name])

function pathApi(platform: NodeJS.Platform): typeof posix | typeof win32 {
  return platform === 'win32' ? win32 : posix
}

function normalize(path: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = pathApi(platform).resolve(path)
  return platform === 'darwin' || platform === 'win32' ? resolved.toLowerCase() : resolved
}

// Some agents create worktrees inside their homes; the guard can't tell such a checkout's files from agent state.
function readCheckoutRoot(): string {
  try {
    return normalize(process.cwd()) + pathApi(process.platform).sep
  } catch {
    // A deleted cwd throws; '' never contains a root, so the generic hint is used.
    return ''
  }
}
const checkoutRoot = readCheckoutRoot()

function realHomes(): string[] {
  const candidates = [process.env.HOME, process.env.USERPROFILE]
  try {
    // Why: HOME does not move this one, so a test that swaps HOME cannot hide the real home.
    candidates.unshift(userInfo().homedir)
  } catch {
    // No passwd entry (some containers): HOME is all there is.
  }
  const homes: string[] = []
  for (const home of candidates) {
    if (!home) {
      continue
    }
    homes.push(home)
    try {
      const canonical = fs.realpathSync(home)
      if (canonical !== home) {
        homes.push(canonical)
      }
    } catch {
      // Missing or inaccessible home (e.g. container): guard the raw path anyway.
    }
  }
  return homes
}

function expandEnvPaths(
  raw: string | undefined,
  homes: readonly string[],
  platform: NodeJS.Platform
): string[] {
  const trimmed = raw?.trim()
  if (!trimmed || trimmed.includes('\0')) {
    return []
  }
  const p = pathApi(platform)
  if (trimmed.startsWith('~/') || (platform === 'win32' && trimmed.startsWith('~\\'))) {
    const tail = trimmed.slice(2)
    return tail ? homes.map((home) => p.join(home, tail)) : []
  }
  return p.isAbsolute(trimmed) ? [trimmed] : []
}

function safeRelativeHomeSubdir(raw: string | undefined, platform: NodeJS.Platform): string | null {
  const trimmed = raw?.trim()
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    pathApi(platform).isAbsolute(trimmed) ||
    /^[\\/]/.test(trimmed) ||
    /^[a-z]:/i.test(trimmed)
  ) {
    return null
  }
  const segments = trimmed.split(/[\\/]/).filter(Boolean)
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    return null
  }
  return trimmed
}

/** Folder roots end in a separator so `~/.orca` never covers `~/.orca-relay`; file prefixes do not. */
export function buildProtectedRoots(input: {
  homes: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
}): string[] {
  const platform = input.platform ?? process.platform
  const p = pathApi(platform)
  const getEnv = (name: string) => readEnvironmentVariable(input.env, name, platform)
  const homes = [...new Set(input.homes.filter(Boolean))]
  const folders: string[] = homes.flatMap((home) => [
    ...AGENT_HOME_ENTRIES.map((entry) => p.join(home, entry)),
    ...XDG_CONFIG_APPS.map((app) => p.join(home, '.config', app)),
    ...XDG_DATA_APPS.map((app) => p.join(home, '.local', 'share', app)),
    ...MACOS_APP_SUPPORT_APPS.map((app) => p.join(home, 'Library', 'Application Support', app)),
    ...WINDOWS_ROAMING_APPS.map((app) => p.join(home, 'AppData', 'Roaming', app)),
    ...WINDOWS_LOCAL_APPS.map((app) => p.join(home, 'AppData', 'Local', app))
  ])
  for (const xdgConfig of expandEnvPaths(getEnv('XDG_CONFIG_HOME'), homes, platform)) {
    for (const app of XDG_CONFIG_APPS) {
      folders.push(p.join(xdgConfig, app))
    }
  }
  for (const xdgData of expandEnvPaths(getEnv('XDG_DATA_HOME'), homes, platform)) {
    for (const app of XDG_DATA_APPS) {
      folders.push(p.join(xdgData, app))
    }
  }
  for (const appData of expandEnvPaths(getEnv('APPDATA'), homes, platform)) {
    for (const app of WINDOWS_ROAMING_APPS) {
      folders.push(p.join(appData, app))
    }
  }
  for (const localAppData of expandEnvPaths(getEnv('LOCALAPPDATA'), homes, platform)) {
    for (const app of WINDOWS_LOCAL_APPS) {
      folders.push(p.join(localAppData, app))
    }
  }
  for (const name of INHERITED_STATE_DIR_ENV) {
    folders.push(...expandEnvPaths(getEnv(name), homes, platform))
  }
  for (const [name, subdir] of INHERITED_SUBDIR_STATE_ENV) {
    for (const base of expandEnvPaths(getEnv(name), homes, platform)) {
      folders.push(p.join(base, subdir))
    }
  }
  for (const name of INHERITED_HOME_SUBDIR_ENV) {
    const rel = safeRelativeHomeSubdir(getEnv(name), platform)
    if (rel) {
      for (const home of homes) {
        folders.push(p.join(home, rel))
      }
    }
  }
  const filePrefixes: string[] = homes.flatMap((home) =>
    AGENT_HOME_FILE_PREFIXES.map((entry) => normalize(p.join(home, entry), platform))
  )
  for (const name of INHERITED_STATE_FILE_ENV) {
    for (const file of expandEnvPaths(getEnv(name), homes, platform)) {
      filePrefixes.push(normalize(file, platform))
      filePrefixes.push(normalize(p.join(p.dirname(file), `.${p.basename(file)}.`), platform))
    }
  }
  return [
    ...new Set([...folders.map((folder) => normalize(folder, platform) + p.sep), ...filePrefixes])
  ]
}

export function findProtectedRoot(
  path: string,
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const normalized = normalize(path, platform) + pathApi(platform).sep
  return roots.find((candidate) => normalized.startsWith(candidate))
}

function protectedRoots(): string[] {
  return buildProtectedRoots({ homes: realHomes(), env: process.env, platform: process.platform })
}

function targetPath(target: unknown): string | null {
  if (typeof target === 'string') {
    return target.startsWith('file:') ? fileURLToPath(target) : target
  }
  if (target instanceof URL) {
    return fileURLToPath(target)
  }
  if (Buffer.isBuffer(target)) {
    return target.toString()
  }
  return null
}

function realClaudeTranscriptWriteOptedIn(path: string): boolean {
  if (process.env.ORCA_REAL_CLAUDE_CLI_TEST !== '1') {
    return false
  }
  const p = pathApi(process.platform)
  const homes = [
    ...realHomes().map((home) => p.join(home, '.claude')),
    process.env.CLAUDE_CONFIG_DIR
  ].filter((home): home is string => Boolean(home))
  return homes.some((home) =>
    normalize(path).startsWith(normalize(p.join(home, 'projects')) + p.sep)
  )
}

function assertOutsideRealHome(state: GuardState, operation: string, target: unknown): void {
  const path = targetPath(target)
  if (path === null || realAgentSuiteOptedIn() || realClaudeTranscriptWriteOptedIn(path)) {
    return
  }
  const root = findProtectedRoot(path, state.roots)
  if (!root) {
    return
  }
  const normalized = normalize(path) + pathApi(process.platform).sep
  const fix =
    normalized.startsWith(checkoutRoot) && checkoutRoot.startsWith(root) && checkoutRoot !== root
      ? `tests can't run from a checkout inside ${root}; use a checkout elsewhere`
      : 'give the test a temp home'
  const error = new Error(
    `[vitest real-agent-home guard] ${operation}(${path}) would write the real agent home under ${root}; ${fix}`
  )
  // Why the stack: the writer that swallowed this is what the failing test has to fix.
  state.violations.push(error.stack?.split('\n').slice(0, 12).join('\n') ?? error.message)
  throw error
}

const WRITE_OPEN_FLAGS = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT

function opensForWrite(flags: unknown): boolean {
  if (typeof flags === 'number') {
    return (flags & WRITE_OPEN_FLAGS) !== 0
  }
  return typeof flags === 'string' && /[wa+]/.test(flags)
}

// Argument positions each mutating call writes to; `open` counts only when its flags write.
const GUARDED_TARGETS: Record<string, readonly number[]> = {
  writeFile: [0],
  appendFile: [0],
  mkdir: [0],
  mkdtemp: [0],
  rename: [0, 1],
  copyFile: [1],
  cp: [1],
  symlink: [1],
  link: [1],
  rm: [0],
  rmdir: [0],
  unlink: [0],
  truncate: [0],
  open: [0]
}

function guard(
  state: GuardState,
  api: typeof fs | typeof fs.promises,
  name: string,
  positions: readonly number[],
  label: string
): void {
  const descriptor = Object.getOwnPropertyDescriptor(api, name)
  const original: unknown = descriptor?.value
  if (!descriptor || typeof original !== 'function') {
    return
  }
  const target = original
  function guarded(this: unknown, ...args: unknown[]): unknown {
    try {
      if (!name.startsWith('open') || opensForWrite(args[1] ?? 'r')) {
        for (const position of positions) {
          assertOutsideRealHome(state, label, args[position])
        }
      }
    } catch (error) {
      if (api === fs.promises) {
        return Promise.reject(error)
      }
      throw error
    }
    return target.apply(this, args)
  }
  Object.defineProperty(api, name, { ...descriptor, value: guarded })
}

function install(): GuardState {
  const state: GuardState = { roots: protectedRoots(), violations: [] }
  for (const [name, positions] of Object.entries(GUARDED_TARGETS)) {
    guard(state, fs, name, positions, `fs.${name}`)
    guard(state, fs, `${name}Sync`, positions, `fs.${name}Sync`)
    guard(state, fs.promises, name, positions, `fs.promises.${name}`)
  }
  guard(state, fs, 'createWriteStream', [0], 'fs.createWriteStream')
  // Re-sync builtin ESM exports or named fs imports keep original unguarded writers.
  syncBuiltinESMExports()
  return state
}

declare global {
  // Wrap once per process; per-file wrapping stacks duplicate guards.
  var orcaRealAgentHomeWriteGuard: GuardState | undefined
}
const state = (globalThis.orcaRealAgentHomeWriteGuard ??= install())
// Clear inherited paths only after capturing guarded roots; suites can supply test-local values.
export function clearInheritedAgentStateEnv(): void {
  const inheritedEnvToUnset = realAgentSuiteOptedIn()
    ? []
    : [...INHERITED_STATE_ENV, ...INHERITED_LIVE_CLI_ENV]
  for (const name of inheritedEnvToUnset) {
    if (name === 'CLAUDE_CONFIG_DIR' && process.env.ORCA_REAL_CLAUDE_CLI_TEST === '1') {
      continue
    }
    delete process.env[name]
  }
}
clearInheritedAgentStateEnv()

/** Drains recorded violations; only the guard's own self-test should need this. */
export function takeRealAgentHomeWriteViolations(): string[] {
  return state.violations.splice(0)
}

function failOnViolations(): void {
  const violations = takeRealAgentHomeWriteViolations()
  if (violations.length > 0) {
    // Rethrow recorded violations: trust writers can swallow call-site errors.
    throw new Error(`[vitest real-agent-home guard]\n${violations.join('\n')}`)
  }
}

afterEach(failOnViolations)
afterAll(failOnViolations)
