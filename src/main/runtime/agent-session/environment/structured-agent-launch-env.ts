import {
  buildConfiguredProxyEnv,
  buildLaunchProxyEnv,
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../../../shared/network/network-proxy'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import { resolveHostAgentBaseEnvironment } from './structured-agent-shell-environment'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type StructuredAgentLaunchEnvSettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'httpProxyUrl' | 'httpProxyBypassRules'
>

const HTTPS_PROXY_UPPER_KEY = 'HTTPS_PROXY'
const ALL_PROXY_UPPER_KEYS = new Set(PROXY_ENVIRONMENT_KEYS.map((key) => key.toUpperCase()))

/** Extracts explicit proxy-family variables from an environment record. */
export function extractExplicitProxyEnv(
  env: Readonly<Record<string, string | undefined>> | undefined
): Record<string, string> {
  if (!env) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && ALL_PROXY_UPPER_KEYS.has(entry[0].toUpperCase())
    )
  )
}

export function replacedProxyUpperKeys(
  overrides: readonly (Readonly<Record<string, string | undefined>> | undefined)[]
): Set<string> {
  const presentUpper = new Set<string>()
  for (const env of overrides) {
    if (!env) {
      continue
    }
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) {
        presentUpper.add(key.toUpperCase())
      }
    }
  }
  // Only HTTPS_PROXY replaces the whole proxy family; HTTP_PROXY, ALL_PROXY, and NO_PROXY replace
  // only their own spellings so HTTPS requests keep the global HTTPS_PROXY behind mandatory proxies.
  if (presentUpper.has(HTTPS_PROXY_UPPER_KEY)) {
    return ALL_PROXY_UPPER_KEYS
  }
  return new Set([...presentUpper].filter((key) => ALL_PROXY_UPPER_KEYS.has(key)))
}

function replacedProxyDeletionCandidates(
  override: Readonly<Record<string, string | undefined>> | undefined,
  inheritedEnv: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform
): string[] {
  if (!override) {
    return []
  }
  const targetUpper = replacedProxyUpperKeys([override])
  if (targetUpper.size === 0) {
    return []
  }
  const keys = new Set<string>()
  for (const candidate of PROXY_ENVIRONMENT_KEYS) {
    if (targetUpper.has(candidate.toUpperCase())) {
      keys.add(candidate)
    }
  }
  if (platform === 'win32' && inheritedEnv) {
    for (const existing of Object.keys(inheritedEnv)) {
      if (targetUpper.has(existing.toUpperCase())) {
        keys.add(existing)
      }
    }
  }
  return [...keys]
}

/** Global/inherited proxy keys shadowed by `override`, including differently-cased Windows aliases in `inheritedEnv`. */
export function overriddenGlobalProxyEnvKeys(
  override: Readonly<Record<string, string | undefined>> | undefined,
  inheritedEnv?: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (!override) {
    return []
  }
  // Keep exact written keys only: daemon/PTY envToDelete deletes by exact property name, so
  // differently-cased inherited Windows aliases (e.g. HTTPS_PROXY when override sets https_proxy) must stay listed.
  const present = new Set(
    Object.entries(override)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key)
  )
  return replacedProxyDeletionCandidates(override, inheritedEnv, platform).filter(
    (key) => !present.has(key)
  )
}

/** Shadowed inherited proxy keys absent by exact name from `finalEnv`, so retained/normalized keys survive `envToDelete`. */
export function proxyDeletionsAbsentFrom(
  override: Readonly<Record<string, string | undefined>> | undefined,
  finalEnv: Readonly<Record<string, string | undefined>>,
  inheritedEnv?: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string[] {
  const present = new Set(
    Object.entries(finalEnv)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key)
  )
  return replacedProxyDeletionCandidates(override, inheritedEnv, platform).filter(
    (key) => !present.has(key)
  )
}

/** Deletes conflicting inherited proxy aliases from `target` before overlaying `override`. */
export function scrubOverriddenProxyEnv(
  target: Record<string, string | undefined>,
  override: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform = process.platform
): void {
  for (const key of overriddenGlobalProxyEnvKeys(override, target, platform)) {
    delete target[key]
  }
}

/** Configured proxy for auxiliary paths that also scrub inherited proxy aliases from the base env. */
export function configuredProxyEnvForScrubbedOverride(
  settings: NetworkProxySettings | null | undefined,
  overrides: readonly (Readonly<Record<string, string | undefined>> | undefined)[]
): Record<string, string> {
  const droppedUpper = replacedProxyUpperKeys(overrides)
  if (droppedUpper.size === ALL_PROXY_UPPER_KEYS.size) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(buildConfiguredProxyEnv(settings)).filter(
      ([key]) => !droppedUpper.has(key.toUpperCase())
    )
  )
}

/** Raw user-configured `agentDefaultEnv[agent]` entries only, excluding Orca permission defaults. */
export function readExplicitAgentDefaultEnv(
  agent: string,
  settings: Partial<Pick<GlobalSettings, 'agentDefaultEnv'>> | null | undefined
): Record<string, string> {
  const configured = settings?.agentDefaultEnv
  const value: unknown = configured && Object.getOwnPropertyDescriptor(configured, agent)?.value
  if (!value || typeof value !== 'object') {
    return {}
  }
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
}

/** Overlay `overlay` onto a copy of `base`, scrubbing inherited proxy aliases replaced by `override`. */
export function overlayWithScrubbedProxyEnv(
  base: Readonly<Record<string, string>>,
  overlay: Readonly<Record<string, string>> | undefined,
  override: Readonly<Record<string, string | undefined>> | undefined = overlay,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const cleaned: Record<string, string> = { ...base }
  scrubOverriddenProxyEnv(cleaned, override, platform)
  return overlayEnvironmentVariables(cleaned, overlay, platform)
}

/** Keep pushed CODEX_HOME only on Codex's own overlay; other chats get it at spawn composition. */
export function scopeHostAccountLaunchEnv(
  agent: string,
  accountEnv: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  if (agent === 'codex' || !Object.hasOwn(accountEnv, 'CODEX_HOME')) {
    return accountEnv
  }
  const { CODEX_HOME: _omitted, ...scoped } = accountEnv
  return scoped
}

/** The settings overlay with the host's account overlay for `agent` on top: the configured proxy, as
 * terminals get it, under the agent's own env and account. */
export function structuredAgentLaunchEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  accountEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const agentEnv = isTuiAgent(agent) ? resolveTuiAgentLaunchEnv(agent, settings) : {}
  const scopedAccountEnv = scopeHostAccountLaunchEnv(agent, accountEnv)
  const explicit = overlayEnvironmentVariables(
    overlayEnvironmentVariables({}, agentEnv, platform),
    scopedAccountEnv,
    platform
  )
  return { ...buildLaunchProxyEnv(settings, explicit, platform), ...explicit }
}

/** The same overlay for a launch that has no account binding yet. */
export function structuredAgentSettingsEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return structuredAgentLaunchEnv(agent, settings, {}, platform)
}

/** Host base env overlaid with global proxy and explicit user `agentDefaultEnv` (never permission defaults). */
export async function resolveHostAgentLaunchEnvironment(
  settings: Pick<
    GlobalSettings,
    'nativeChatInheritShellEnvironment' | 'nativeChatShellEnvironmentVariables'
  > &
    Partial<StructuredAgentLaunchEnvSettings>,
  agentId?: string
): Promise<Record<string, string>> {
  const base = await resolveHostAgentBaseEnvironment(settings)
  if (!agentId) {
    return base
  }
  const explicitEnv = readExplicitAgentDefaultEnv(agentId, settings)
  const overlay = overlayEnvironmentVariables(
    configuredProxyEnvForScrubbedOverride(settings, [explicitEnv]),
    explicitEnv,
    process.platform
  )
  return overlayWithScrubbedProxyEnv(base, overlay, explicitEnv, process.platform)
}
