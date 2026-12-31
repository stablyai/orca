import { CLAUDE_ENTRYPOINT_ENV } from './claude-chat-entrypoint'
import { stripAutoAppliedWindowsCompatLayers } from './windows-compat-layer-env'

// A launching Claude or Codex task's identity, messaging access and runtime selection do not belong to independent processes.
export const PARENT_AGENT_SESSION_STAMP_ENV_KEYS = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_BRIDGE_SESSION_ID',
  'CLAUDE_CODE_HOST_SESSION_ID',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  CLAUDE_ENTRYPOINT_ENV,
  'CLAUDE_CODE_DESKTOP_APP_VERSION',
  'CLAUDE_EFFORT',
  'CLAUDE_PID',
  'CLAUDE_AGENT_SDK_VERSION',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'CODEX_TOOL_CALL_ID',
  'CODEX_VERSION',
  'CODEX_CI',
  'CODEX_PERMISSION_PROFILE',
  'CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS',
  'CODEX_PLUGIN_METRICS_OUTPUT',
  // Registered Core needs Codex Desktop's package identity, which no Orca-launched process has (#39272).
  'CODEX_WINDOWS_REGISTERED_CORE'
] as const

// Host-owned integration tokens read by Orca itself; child agents, chats, and terminals should not inherit them.
export const ORCA_HOST_CREDENTIAL_ENV_KEYS = [
  'ORCA_AZURE_DEVOPS_TOKEN',
  'ORCA_AZURE_DEVOPS_PAT',
  'ORCA_AZURE_DEVOPS_ACCESS_TOKEN',
  'ORCA_GITEA_TOKEN',
  'ORCA_BITBUCKET_ACCESS_TOKEN',
  'ORCA_BITBUCKET_API_TOKEN'
] as const

// Each agent forces these on its shell tool; any other value, or no such parent, is the user's own choice.
const PARENT_AGENT_TOOL_OVERRIDES = [
  { marker: 'CLAUDECODE', value: 'true', keys: ['GIT_EDITOR'] },
  { marker: 'CODEX_CI', value: 'cat', keys: ['PAGER', 'GIT_PAGER', 'GH_PAGER'] }
] as const

const stampKeys = new Set<string>([
  ...PARENT_AGENT_SESSION_STAMP_ENV_KEYS,
  ...ORCA_HOST_CREDENTIAL_ENV_KEYS
])

export function canonicalAgentSessionStampEnvKey(key: string, platform: NodeJS.Platform): string {
  const normalized = platform === 'win32' ? key.toUpperCase() : key
  return stampKeys.has(normalized) ? normalized : key
}

function stripParentAgentToolOverrides(
  env: NodeJS.ProcessEnv,
  launchEnv: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): void {
  const matches = (key: string, name: string): boolean =>
    (platform === 'win32' ? key.toUpperCase() : key) === name
  for (const { marker, value, keys } of PARENT_AGENT_TOOL_OVERRIDES) {
    if (!Object.keys(env).some((key) => matches(key, marker) && env[key] === '1')) {
      continue
    }
    for (const name of keys) {
      const explicitKeys = Object.keys(launchEnv).filter(
        (key) => matches(key, name) && launchEnv[key] !== undefined
      )
      const explicitPresentInEnv = explicitKeys.some((key) => Object.hasOwn(env, key))
      for (const key of Object.keys(env)) {
        if (!matches(key, name) || env[key] !== value) {
          continue
        }
        // Keep an explicit launch override, but still drop a differently cased inherited twin on Windows.
        if (explicitKeys.length > 0 && (!explicitPresentInEnv || explicitKeys.includes(key))) {
          continue
        }
        delete env[key]
      }
    }
  }
}

/** The separate launch overlay, never the merged environment, owns any deliberate session values. */
export function stripInheritedAgentSessionEnv(
  env: NodeJS.ProcessEnv,
  {
    launchEnv,
    envToDelete = [],
    platform = process.platform
  }: {
    launchEnv?: NodeJS.ProcessEnv
    envToDelete?: readonly string[]
    platform?: NodeJS.Platform
  } = {}
): void {
  // Runs first: the stamps removed below identify the parent agent.
  stripParentAgentToolOverrides(env, launchEnv ?? {}, platform)
  const explicit = Object.entries(launchEnv ?? {})
  for (const key of Object.keys(env)) {
    if (stampKeys.has(canonicalAgentSessionStampEnvKey(key, platform))) {
      delete env[key]
    }
  }
  for (const [key, value] of explicit) {
    const canonical = canonicalAgentSessionStampEnvKey(key, platform)
    if (value !== undefined && stampKeys.has(canonical)) {
      env[canonical] = value
    }
  }
  for (const key of envToDelete) {
    const canonical = canonicalAgentSessionStampEnvKey(key, platform)
    if (stampKeys.has(canonical)) {
      delete env[canonical]
    }
  }
  stripAutoAppliedWindowsCompatLayers(env, platform)
}

export type AdoptedVirtualDisplay = {
  readonly display: string
  readonly xauthority: string | null
}

let adoptedVirtualDisplay: AdoptedVirtualDisplay | null = null

export function setAdoptedVirtualDisplay(adopted: AdoptedVirtualDisplay | null): void {
  adoptedVirtualDisplay = adopted
}

export function getAdoptedVirtualDisplay(): AdoptedVirtualDisplay | null {
  return adoptedVirtualDisplay
}

/** Drop Orca's private headless Xvfb display and cookie unless the caller requested them. */
export function removeOrcaVirtualDisplayEnv(
  env: NodeJS.ProcessEnv,
  explicitEnv?: Readonly<Record<string, string | undefined>>
): void {
  if (!adoptedVirtualDisplay) {
    return
  }
  if (env.DISPLAY === adoptedVirtualDisplay.display && explicitEnv?.DISPLAY === undefined) {
    delete env.DISPLAY
  }
  if (
    adoptedVirtualDisplay.xauthority !== null &&
    env.XAUTHORITY === adoptedVirtualDisplay.xauthority &&
    explicitEnv?.XAUTHORITY === undefined
  ) {
    delete env.XAUTHORITY
  }
}

/** Keys to delete from a surviving daemon's env when Orca is running on its own virtual display. */
export function envToDeleteForOrcaVirtualDisplay(
  envToDelete: readonly string[] | undefined,
  explicitEnv?: Readonly<Record<string, string | undefined>>
): readonly string[] | undefined {
  if (!adoptedVirtualDisplay) {
    return envToDelete
  }
  const extra: string[] = []
  if (explicitEnv?.DISPLAY === undefined && !envToDelete?.includes('DISPLAY')) {
    extra.push('DISPLAY')
  }
  if (
    adoptedVirtualDisplay.xauthority !== null &&
    explicitEnv?.XAUTHORITY === undefined &&
    !envToDelete?.includes('XAUTHORITY')
  ) {
    extra.push('XAUTHORITY')
  }
  return extra.length === 0 ? envToDelete : [...(envToDelete ?? []), ...extra]
}

/** Orca's own environment as an independent child's base, without the agent session that launched Orca. */
export function processEnvWithoutAgentSession(
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env = { ...process.env }
  stripInheritedAgentSessionEnv(env, { platform })
  removeOrcaVirtualDisplayEnv(env)
  return env
}
