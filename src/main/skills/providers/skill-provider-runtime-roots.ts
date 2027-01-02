import { homedir } from 'node:os'
import path, { isAbsolute, join, posix, resolve, win32 } from 'node:path'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { restoreOrStripOverlayEnv } from '../../../shared/agent-launch/startup/agent-overlay-env'
import { normalizedOmpProfile } from '../../../shared/agent-launch/startup/omp-profile'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { SKILL_INSTALL_PROVIDERS } from '../../../shared/skills/installation/skill-install-providers'
import { buildWslCapturedLoginShellCommand } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import {
  type DefaultHermesHomeInput,
  resolveDefaultHermesHome
} from '../../hermes/hermes-default-home'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { qoderUserConfigDir } from '../../qoder/qoder-config-dir'
import { qwenTrustConfigDir } from '../../qwen-code/qwen-config-dir'
import { resolveGajaeCodeHomeForEnv } from '../../gajae-code/gajae-code-configured-model'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import type { SkillProviderRootOverrides } from './skill-provider-destinations'

const PROVIDER_ROOT_MAX_LENGTH = 32_768
const WSL_ENV_PROBE_TIMEOUT_MS = 8_000
const WSL_ENV_PROBE_VALUE_MAX_LENGTH = 4_096
// Room for rc output ahead of the fence; a clipped fence reads as a failed probe.
const WSL_ENV_PROBE_MAX_BYTES = 65_536
const PROVIDER_HOME_ENVS = SKILL_INSTALL_PROVIDERS.flatMap((provider) =>
  provider.homeEnv ? [{ id: provider.id, name: provider.homeEnv }] : []
)
// Why $HOME first: unusable homes are judged against the guest's own home.
const WSL_PROVIDER_HOMES_PROBE = buildWslCapturedLoginShellCommand(
  `printf '%s\\0' "$HOME" ${PROVIDER_HOME_ENVS.map(({ name }) => `"\${${name}:-}"`).join(' ')} "\${GJC_CONFIG_DIR:-}"`
)

type HomePathApi = {
  dirname: (path: string) => string
  isAbsolute: (path: string) => boolean
  relative: (from: string, to: string) => string
  sep: string
  resolve: (...paths: string[]) => string
  join: (...paths: string[]) => string
}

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

function normalizedRoot(value: string | undefined, pathApi: HomePathApi = path): string | null {
  const candidate = value?.trim()
  if (
    !candidate ||
    candidate.length > PROVIDER_ROOT_MAX_LENGTH ||
    candidate.includes('\0') ||
    !pathApi.isAbsolute(candidate)
  ) {
    return null
  }
  return pathApi.resolve(candidate)
}

export function resolveEnvironmentSkillProviderRoots(
  env: NodeJS.ProcessEnv = process.env,
  userHome: string = homedir(),
  platform: NodeJS.Platform = process.platform
): SkillProviderRootOverrides {
  const roots: SkillProviderRootOverrides = {}
  const pathApi: HomePathApi = platform === 'win32' ? win32 : posix
  for (const provider of SKILL_INSTALL_PROVIDERS) {
    const home = provider.homeEnv ? normalizedRoot(env[provider.homeEnv], pathApi) : null
    const userHomeRoot = pathApi.resolve(userHome)
    // GJC intentionally accepts its home directory as its agent directory; keep unrelated
    // provider overrides bound to the stricter ancestor rejection.
    if (
      home &&
      (isUsableProviderHome(home, userHomeRoot, pathApi) ||
        (provider.id === 'gajae-code' &&
          (platform === 'win32'
            ? home.toLowerCase() === userHomeRoot.toLowerCase()
            : home === userHomeRoot)))
    ) {
      roots[provider.id] = pathApi.join(home, 'skills')
    }
  }
  if (!roots['gajae-code'] && env.GJC_CONFIG_DIR?.trim()) {
    roots['gajae-code'] = pathApi.join(
      resolveGajaeCodeHomeForEnv({ GJC_CONFIG_DIR: env.GJC_CONFIG_DIR }, userHome, platform),
      'skills'
    )
  }
  return roots
}

// HERMES_HOME and DSH_HOME relocate their agent homes; honor them without adding install-provider overrides.
export function resolveEnvironmentHomeSkillsRoot(
  variable: 'HERMES_HOME' | 'DSH_HOME',
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const agentHome = normalizedRoot(env[variable])
  return agentHome ? join(agentHome, 'skills') : null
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
  if (owner === 'qoder' || owner === 'qoder-cn') {
    return resolveQoderSkillsRoot(homeDir, env, owner === 'qoder-cn' ? '.qoder-cn' : '.qoder')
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

export function resolveDefaultHermesSkillsRoot(input: DefaultHermesHomeInput): string {
  return join(resolveDefaultHermesHome(input), 'skills')
}

export function resolveQoderSkillsRoot(
  homeDir: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
  configDirName: '.qoder' | '.qoder-cn' = '.qoder'
): string {
  const candidate = normalizedRoot(qoderUserConfigDir(env, homeDir, configDirName))
  const configDir =
    candidate && isUsableProviderHome(candidate, resolve(homeDir), path)
      ? candidate
      : join(homeDir, configDirName)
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
    // `$HOME`, provider homes, then GJC_CONFIG_DIR, all NUL-terminated.
    const fields = (await probe(distro))?.split('\0') ?? []
    if (fields.length !== PROVIDER_HOME_ENVS.length + 3) {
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
      if (
        home &&
        (isUsableProviderHome(home, userHome, posix) || (id === 'gajae-code' && home === userHome))
      ) {
        roots[id] = toWindowsWslPath(`${home}/skills`, distro)
      }
    })
    const configDir = values[PROVIDER_HOME_ENVS.length]
    if (!roots['gajae-code'] && configDir?.trim()) {
      const home = resolveGajaeCodeHomeForEnv({ GJC_CONFIG_DIR: configDir }, userHome, 'linux')
      roots['gajae-code'] = toWindowsWslPath(posix.join(home, 'skills'), distro)
    }
    return roots
  } catch {
    return {}
  }
}
