import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path, { dirname, isAbsolute, join, posix, resolve } from 'node:path'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { resolveHermesActiveProfileHome } from '#shared/hermes/hermes-active-profile-home'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { restoreOrStripOverlayEnv } from '../../../shared/agent-launch/startup/agent-overlay-env'
import { normalizedOmpProfile } from '../../../shared/agent-launch/startup/omp-profile'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { SKILL_INSTALL_PROVIDERS } from '../../../shared/skills/installation/skill-install-providers'
import { buildWslCapturedLoginShellCommand } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { resolveDefaultHermesHomeAsync } from '../../hermes/hermes-default-home'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { qoderUserConfigDir } from '../../qoder/qoder-config-dir'
import { qwenTrustConfigDir } from '../../qwen-code/qwen-config-dir'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import type { SkillProviderRootOverrides } from './skill-provider-destinations'

const PROVIDER_ROOT_MAX_LENGTH = 32_768
const HERMES_PROFILE_CHECK_TIMEOUT_MS = 1_000
const WSL_ENV_PROBE_TIMEOUT_MS = 8_000
const WSL_ENV_PROBE_VALUE_MAX_LENGTH = 4_096
// Room for rc output ahead of the fence; a clipped fence reads as a failed probe.
const WSL_ENV_PROBE_MAX_BYTES = 65_536
const PROVIDER_HOME_ENVS = SKILL_INSTALL_PROVIDERS.flatMap((provider) =>
  provider.homeEnv ? [{ id: provider.id, name: provider.homeEnv }] : []
)
// Why $HOME first: unusable homes are judged against the guest's own home.
const WSL_PROVIDER_HOMES_PROBE = buildWslCapturedLoginShellCommand(
  `printf '%s\\0' "$HOME" ${PROVIDER_HOME_ENVS.map(({ name }) => `"\${${name}:-}"`).join(' ')}`
)

type HomePathApi = Pick<typeof posix, 'dirname' | 'isAbsolute' | 'relative' | 'sep'>

/** Apply Kiro's root/home/ancestor rejection to every provider override so unrelated top-level folders cannot become skill roots. */
function isUsableProviderHome(candidate: string, userHome: string, pathApi: HomePathApi): boolean {
  if (pathApi.dirname(candidate) === candidate) {
    return false
  }
  const toUserHome = pathApi.relative(candidate, userHome)
  return (
    toUserHome === '..' ||
    toUserHome.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(toUserHome)
  )
}

function normalizedRoot(value: string | undefined): string | null {
  const candidate = value?.trim()
  if (
    !candidate ||
    candidate.length > PROVIDER_ROOT_MAX_LENGTH ||
    candidate.includes('\0') ||
    !isAbsolute(candidate)
  ) {
    return null
  }
  return resolve(candidate)
}

export function resolveEnvironmentSkillProviderRoots(
  env: NodeJS.ProcessEnv = process.env,
  userHome: string = homedir()
): SkillProviderRootOverrides {
  const resolvedUserHome = resolve(userHome)
  const roots: SkillProviderRootOverrides = {}
  for (const provider of SKILL_INSTALL_PROVIDERS) {
    const home = provider.homeEnv ? normalizedRoot(env[provider.homeEnv]) : null
    if (home && isUsableProviderHome(home, resolvedUserHome, path)) {
      roots[provider.id] = join(home, 'skills')
    }
  }
  return roots
}

// Pi and Prime Agent expand a leading `~` themselves; Copilot and Droid read it as a relative path.
const HOME_SKILL_ENV_OVERRIDES: Readonly<
  Partial<
    Record<AgentType, { variable: string; subSegments: readonly string[]; expandsHome?: true }>
  >
> = {
  copilot: { variable: 'COPILOT_HOME', subSegments: ['skills'] },
  droid: { variable: 'FACTORY_HOME_OVERRIDE', subSegments: ['.factory', 'skills'] },
  dsh: { variable: 'DSH_HOME', subSegments: ['skills'] },
  pi: { variable: 'PI_CODING_AGENT_DIR', subSegments: ['skills'], expandsHome: true },
  'prime-agent': {
    variable: 'PRIME_AGENT_CODING_AGENT_DIR',
    subSegments: ['skills'],
    expandsHome: true
  }
}

function usableOmpConfigDirName(value: string | undefined): string {
  const trimmed = value?.trim()
  if (
    !trimmed ||
    trimmed.length > PROVIDER_ROOT_MAX_LENGTH ||
    trimmed.includes('\0') ||
    isAbsolute(trimmed) ||
    /^[a-z]:/i.test(trimmed) ||
    trimmed.split(/[\\/]/).includes('..')
  ) {
    return '.omp'
  }
  return trimmed
}

/** Resolve OMP's home skill root, matching OMP's profile, PI_CODING_AGENT_DIR, and PI_CONFIG_DIR precedence. */
export function resolveOmpSkillsRoot(
  homeDir: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  const defaultRoot = join(homeDir, '.omp', 'agent', 'skills')
  const resolvedHome = resolve(homeDir)
  const configDirName = usableOmpConfigDirName(readEnvironmentVariable(env, 'PI_CONFIG_DIR'))
  const ompProfile = readEnvironmentVariable(env, 'OMP_PROFILE')
  const piProfile = readEnvironmentVariable(env, 'PI_PROFILE')
  const profile = normalizedOmpProfile(ompProfile !== undefined ? ompProfile : piProfile)
  if (profile === null) {
    return defaultRoot
  }
  const agentDirOf = (name: string) => resolve(homeDir, configDirName, 'profiles', name, 'agent')
  if (profile) {
    const profileAgentDir = agentDirOf(profile)
    return isUsableProviderHome(profileAgentDir, resolvedHome, path)
      ? join(profileAgentDir, 'skills')
      : defaultRoot
  }
  const rawAgentDir = readEnvironmentVariable(env, 'PI_CODING_AGENT_DIR')?.trim()
  // OMP ignores a folder a parent run derived from the PI_PROFILE that OMP_PROFILE now overrides.
  const inheritedProfile = normalizedOmpProfile(piProfile)
  if (rawAgentDir && !(inheritedProfile && rawAgentDir === agentDirOf(inheritedProfile))) {
    const relocated = normalizedRoot(expandLeadingHomePath(rawAgentDir, homeDir))
    if (relocated && isUsableProviderHome(relocated, resolvedHome, path)) {
      return join(relocated, 'skills')
    }
  }
  const defaultAgentDir = resolve(homeDir, configDirName, 'agent')
  return isUsableProviderHome(defaultAgentDir, resolvedHome, path)
    ? join(defaultAgentDir, 'skills')
    : defaultRoot
}

/** Resolve an agent's own home skill folder, honoring its host env override when valid. */
export function resolveHomeSkillFolderRoot(
  owner: AgentType,
  homeDir: string,
  defaultSegments: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): string {
  if (owner === 'omp') {
    return resolveOmpSkillsRoot(homeDir, env)
  }
  if (owner === 'qoder') {
    return resolveQoderSkillsRoot(homeDir, env)
  }
  const override = HOME_SKILL_ENV_OVERRIDES[owner]
  const value = override ? env[override.variable]?.trim() : undefined
  const relocated = normalizedRoot(
    value && override?.expandsHome ? expandLeadingHomePath(value, homeDir) : value
  )
  return relocated && override
    ? join(relocated, ...override.subSegments)
    : join(homeDir, ...defaultSegments)
}

export function resolveQoderSkillsRoot(
  homeDir: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  const candidate = normalizedRoot(qoderUserConfigDir(env, homeDir, '.qoder'))
  const configDir =
    candidate && isUsableProviderHome(candidate, resolve(homeDir), path)
      ? candidate
      : join(homeDir, '.qoder')
  return join(configDir, 'skills')
}

export function resolveQwenCodeSkillsRoot(
  homeDir: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  const candidate = normalizedRoot(qwenTrustConfigDir(env, homeDir))
  const configDir =
    candidate && isUsableProviderHome(candidate, resolve(homeDir), path)
      ? candidate
      : join(homeDir, '.qwen')
  return join(configDir, 'skills')
}

/** The user's own OPENCODE_CONFIG_DIR, never an inherited Orca overlay. */
function userOpenCodeConfigDir(env: NodeJS.ProcessEnv): string | null {
  const keys = {
    primary: 'OPENCODE_CONFIG_DIR',
    overlay: 'ORCA_OPENCODE_CONFIG_DIR',
    source: 'ORCA_OPENCODE_SOURCE_CONFIG_DIR'
  }
  const userEnv: Record<string, string> = {}
  for (const name of Object.values(keys)) {
    const value = readEnvironmentVariable(env, name)?.trim()
    if (value) {
      userEnv[name] = value
    }
  }
  restoreOrStripOverlayEnv(userEnv, { ...keys, preserveExplicitPrimary: true }, {})
  return normalizedRoot(userEnv.OPENCODE_CONFIG_DIR)
}

/** The global skills folder first; OpenCode 1.x also loads OPENCODE_CONFIG_DIR's, 2.x only that one. */
export function resolveOpenCodeSkillsRoots(
  homeDir: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const globalRoot = join(
    resolveOpenCodeConfigDirectory({ XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }, homeDir),
    'skills'
  )
  const configDir = userOpenCodeConfigDir(env)
  return configDir && isUsableProviderHome(configDir, resolve(homeDir), path)
    ? [...new Set([globalRoot, join(configDir, 'skills')])]
    : [globalRoot]
}

export function withClaudeSkillProviderRoot(
  roots: SkillProviderRootOverrides,
  claudeConfigDirectory: string | null | undefined
): SkillProviderRootOverrides {
  const configDirectory = normalizedRoot(claudeConfigDirectory ?? undefined)
  return configDirectory ? { ...roots, claude: join(configDirectory, 'skills') } : roots
}

async function isExistingDirectoryAsync(candidate: string): Promise<boolean> {
  return stat(candidate).then(
    (entry) => entry.isDirectory(),
    () => false
  )
}

/** Resolve Hermes' Windows `%LOCALAPPDATA%\hermes` default and, for installs, its sticky `active_profile`. */
export async function withHermesSkillProviderRoot(
  roots: SkillProviderRootOverrides,
  homeDirectory: string,
  options: { followActiveProfile?: boolean; env?: NodeJS.ProcessEnv } = {}
): Promise<SkillProviderRootOverrides> {
  const env = options.env ?? process.env
  const resolvedUserHome = resolve(homeDirectory)
  const defaultDotfolder = join(homeDirectory, '.hermes')
  let baseHome: string
  if (roots.hermes) {
    baseHome = dirname(roots.hermes)
  } else {
    const resolvedDefault = await withTimeoutResult(
      resolveDefaultHermesHomeAsync({
        env,
        homeDir: homeDirectory,
        directoryExists: isExistingDirectoryAsync
      }),
      HERMES_PROFILE_CHECK_TIMEOUT_MS
    )
    baseHome = resolvedDefault.ok ? resolvedDefault.value : defaultDotfolder
  }
  let resolvedHome = baseHome
  // Reading active_profile on a WSL share could start a stopped distro.
  if (options.followActiveProfile !== false && !wslDistroForPath(baseHome)) {
    const active = await withTimeoutResult(
      resolveHermesActiveProfileHome(baseHome),
      HERMES_PROFILE_CHECK_TIMEOUT_MS
    )
    if (active.ok) {
      resolvedHome = active.value
    }
  }
  if (resolve(resolvedHome) === resolve(defaultDotfolder)) {
    return roots
  }
  if (roots.hermes && resolvedHome === baseHome) {
    return roots
  }
  return isUsableProviderHome(resolvedHome, resolvedUserHome, path)
    ? { ...roots, hermes: join(resolvedHome, 'skills') }
    : roots
}

type WslEnvironmentProbe = (distro: string) => Promise<string | null>

async function probeWslProviderHomes(distro: string): Promise<string | null> {
  const result = await runWslProcess({
    distro,
    // The fenced command starts its own login shell; avoid a second probe within the 8s budget.
    loginPath: 'none',
    script: WSL_PROVIDER_HOMES_PROBE.command,
    shell: 'sh',
    timeoutMs: WSL_ENV_PROBE_TIMEOUT_MS,
    maxOutputBytes: WSL_ENV_PROBE_MAX_BYTES
  })
  if (result.code !== 0 || result.timedOut) {
    return null
  }
  return WSL_PROVIDER_HOMES_PROBE.readStdout(result.stdout)
}

function cleanWslPath(value: string): string | null {
  const candidate = value.trim()
  if (
    !candidate ||
    candidate.length > WSL_ENV_PROBE_VALUE_MAX_LENGTH ||
    !candidate.startsWith('/') ||
    candidate.includes('\\') ||
    Array.from(candidate).some((character) => {
      const code = character.charCodeAt(0)
      return code <= 0x1f || code === 0x7f
    })
  ) {
    return null
  }
  return posix.resolve(candidate)
}

/** Read every table homeEnv in one guest login-shell probe. */
export async function resolveWslSkillProviderRoots(
  distro: string,
  probe: WslEnvironmentProbe = probeWslProviderHomes
): Promise<SkillProviderRootOverrides> {
  try {
    // `$HOME` then each value, all NUL-terminated; any other shape is a broken probe.
    const fields = (await probe(distro))?.split('\0') ?? []
    if (fields.length !== PROVIDER_HOME_ENVS.length + 2) {
      return {}
    }
    const [rawUserHome, ...values] = fields
    // Without the guest home the root/home/ancestor guard cannot run.
    const userHome = cleanWslPath(rawUserHome)
    if (!userHome) {
      return {}
    }
    const roots: SkillProviderRootOverrides = {}
    PROVIDER_HOME_ENVS.forEach(({ id }, index) => {
      const home = cleanWslPath(values[index])
      if (home && isUsableProviderHome(home, userHome, posix)) {
        roots[id] = toWindowsWslPath(`${home}/skills`, distro)
      }
    })
    return roots
  } catch {
    return {}
  }
}
