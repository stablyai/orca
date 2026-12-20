import {
  AGENT_HOOK_TARGETS,
  isAgentHookTarget,
  type AgentHookInstallStatus,
  type AgentHookTarget
} from './agent-hook-types'
import {
  isAgentStatusHooksEnabled,
  type AgentStatusHooksSettings
} from './agent-status-hooks-setting'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isTuiAgentEnabled } from '../../agent-launch/catalog/tui-agent-selection'

export const PLUGIN_AGENT_HOOK_CONSENT_TARGETS = [
  'opencode',
  'opencode2',
  'pi',
  'omp',
  'prime-agent'
] as const

export type PluginAgentHookConsentTarget = (typeof PLUGIN_AGENT_HOOK_CONSENT_TARGETS)[number]
export const AGENT_HOOK_CONSENT_TARGETS = [
  ...AGENT_HOOK_TARGETS,
  ...PLUGIN_AGENT_HOOK_CONSENT_TARGETS
] as const
export type AgentHookConsentTarget = AgentHookTarget | PluginAgentHookConsentTarget

export function isPluginAgentHookConsentTarget(
  value: unknown
): value is PluginAgentHookConsentTarget {
  return (
    typeof value === 'string' && PLUGIN_AGENT_HOOK_CONSENT_TARGETS.some((agent) => agent === value)
  )
}

export function isAgentHookConsentTarget(value: unknown): value is AgentHookConsentTarget {
  return isAgentHookTarget(value) || isPluginAgentHookConsentTarget(value)
}

export type AgentHookConsentDecision = 'granted' | 'declined'

/** Per-agent answer to "Install hooks for <agent>?"; a missing agent has not been asked. */
export type AgentHookConsent = Partial<Record<AgentHookConsentTarget, AgentHookConsentDecision>>

// Keep the consent surfaces off until all execution hosts can enforce admission.
export const AGENT_HOOK_CONSENT_ACTIVE = false

/** Version 1 came from builds that still installed by default, so it proves nothing. */
export type AgentHookAdmission =
  | { version: 1; state: 'candidate' | 'new' }
  | { version: 2; state: 'new' }

export const AGENT_HOOK_BIRTH_ADMISSION = { version: 2, state: 'new' } as const

export function isKnownAgentHookAdmission(value: unknown): value is AgentHookAdmission {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const version = Reflect.get(value, 'version')
  const state = Reflect.get(value, 'state')
  return (
    (version === 2 && state === 'new') ||
    (version === 1 && (state === 'candidate' || state === 'new'))
  )
}

/** The whole-computer answer: never ask again, or install for every agent including ones added later. */
export type AgentHookPrompt = 'never' | 'all'

export type AgentHookConsentGlobalSettings = {
  agentHookAdmission?: AgentHookAdmission
  agentHookPrompt?: AgentHookPrompt
  /** Per-agent answer to "Install hooks for <agent>?"; a missing agent has not been asked. */
  agentHookConsent?: AgentHookConsent
}

type ConsentSettings = AgentHookConsentGlobalSettings | null | undefined

/** Only a profile born on a clean computer under a consent build is asked; every other profile keeps installing by default. */
export function isAgentHookConsentProfile(
  settings: ConsentSettings,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  const admission = settings?.agentHookAdmission
  return active && admission?.version === 2 && admission.state === 'new'
}

export function readAgentHookPrompt(settings: ConsentSettings): AgentHookPrompt | null {
  const prompt = settings?.agentHookPrompt
  return prompt === 'never' || prompt === 'all' ? prompt : null
}

const isConsentRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function hasValidAgentHookConsentFields(settings: ConsentSettings): boolean {
  const prompt: unknown = settings?.agentHookPrompt
  if (prompt !== undefined && prompt !== 'never' && prompt !== 'all') {
    return false
  }
  const consent: unknown = settings?.agentHookConsent
  if (consent === undefined) {
    return true
  }
  return (
    isConsentRecord(consent) &&
    Object.entries(consent).every(
      ([agent, decision]) =>
        isAgentHookConsentTarget(agent) && (decision === 'granted' || decision === 'declined')
    )
  )
}

/** Pure owner-local hooks switch; treatment uses its saved answer without mutating legacy transport settings. */
export function isLocalAgentStatusHooksEnabled(
  settings: AgentStatusHooksSettings & ConsentSettings,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  if (!isAgentHookConsentProfile(settings, active)) {
    return isAgentStatusHooksEnabled(settings)
  }
  return hasValidAgentHookConsentFields(settings) && readAgentHookPrompt(settings) === 'all'
}

export type AgentHookInstallPermission = (agent: string) => boolean

/** Reads current settings on each check when consent is active; undefined when off so callers avoid extra reads. */
export function agentHookInstallPermission(
  getSettings: (() => ConsentSettings) | undefined,
  active = AGENT_HOOK_CONSENT_ACTIVE
): AgentHookInstallPermission | undefined {
  return active && getSettings
    ? (agent) => isAgentHookInstallAllowed(getSettings(), agent, active)
    : undefined
}

/** Outside a consent profile every agent installs by default; inside one, only when master is `'all'` and not declined. */
export function isAgentHookInstallAllowed(
  settings: ConsentSettings,
  agent: string,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  if (!isAgentHookConsentProfile(settings, active) || !isAgentHookConsentTarget(agent)) {
    return true
  }
  return (
    hasValidAgentHookConsentFields(settings) &&
    readAgentHookPrompt(settings) === 'all' &&
    readAgentHookConsent(settings, agent) !== 'declined'
  )
}

export function isAgentHookInstallEnabled(
  settings: AgentStatusHooksSettings & ConsentSettings,
  agent: TuiAgent,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  return (
    isLocalAgentStatusHooksEnabled(settings, active) &&
    isTuiAgentEnabled(agent, settings?.disabledTuiAgents) &&
    isAgentHookInstallAllowed(settings, agent, active)
  )
}

/**
 * Settings as another host sees them: an SSH host, WSL guest or paired host sets up its own hooks by
 * default, so this computer's new-profile record never holds back or removes hooks there.
 */
export function agentHookSettingsForOtherHost<T extends null | undefined>(
  settings: T,
  active?: boolean
): T
export function agentHookSettingsForOtherHost<T extends ConsentSettings>(
  settings: T,
  active?: boolean
): T | (Omit<NonNullable<T>, 'agentHookAdmission'> & { agentHookAdmission: undefined })
export function agentHookSettingsForOtherHost<T extends ConsentSettings>(
  settings: T,
  active = AGENT_HOOK_CONSENT_ACTIVE
): T | (Omit<NonNullable<T>, 'agentHookAdmission'> & { agentHookAdmission: undefined }) {
  if (!settings || !isAgentHookConsentProfile(settings, active)) {
    return settings
  }
  return { ...settings, agentHookAdmission: undefined }
}

/** Replaces the stored exception map with valid entries from `update`; never merges stale keys. */
export function agentHookConsentPatch(
  _before: AgentHookConsent | undefined,
  update: unknown
): AgentHookConsentGlobalSettings {
  return update === undefined ? {} : { agentHookConsent: parseAgentHookConsent(update) }
}

export const agentHookMasterOnPatch = (): Pick<
  AgentHookConsentGlobalSettings,
  'agentHookPrompt' | 'agentHookConsent'
> => ({ agentHookPrompt: 'all', agentHookConsent: {} })

export const agentHookMasterOffPatch = (): Pick<
  AgentHookConsentGlobalSettings,
  'agentHookPrompt'
> => ({ agentHookPrompt: 'never' })

// Step 1 of master off: fence every writer by declining the full roster while keeping master `'all'`.
export const agentHookMasterOffPendingPatch = (): Pick<
  AgentHookConsentGlobalSettings,
  'agentHookPrompt' | 'agentHookConsent'
> => ({
  agentHookPrompt: 'all',
  agentHookConsent: Object.fromEntries(
    AGENT_HOOK_CONSENT_TARGETS.map((agent) => [agent, 'declined'] as const)
  )
})

function declinedExclusions(
  current: AgentHookConsent | undefined,
  omit?: ReadonlySet<AgentHookConsentTarget>
): AgentHookConsent {
  const next: AgentHookConsent = {}
  if (isConsentRecord(current)) {
    for (const [key, decision] of Object.entries(current)) {
      if (isAgentHookConsentTarget(key) && decision === 'declined' && !omit?.has(key)) {
        next[key] = 'declined'
      }
    }
  }
  return next
}

export function replaceAgentHookExclusion(
  current: AgentHookConsent | undefined,
  agent: AgentHookConsentTarget,
  excluded: boolean
): AgentHookConsent {
  const next = declinedExclusions(current, new Set([agent]))
  if (excluded) {
    next[agent] = 'declined'
  }
  return next
}

// Step 3 of master off: all verified -> `'never'` + `{}`; any failure -> stay `'all'` and drop failed agents' exclusions.
export function agentHookMasterOffPatchFromResults(
  current: AgentHookConsent | undefined,
  results: {
    removedAgents: readonly AgentHookConsentTarget[]
    failedAgents: readonly AgentHookConsentTarget[]
  }
): Pick<AgentHookConsentGlobalSettings, 'agentHookPrompt' | 'agentHookConsent'> {
  if (results.failedAgents.length === 0) {
    return { agentHookPrompt: 'never', agentHookConsent: {} }
  }
  const failed = new Set<AgentHookConsentTarget>(results.failedAgents)
  const next = declinedExclusions(current, failed)
  for (const agent of results.removedAgents) {
    if (!failed.has(agent)) {
      next[agent] = 'declined'
    }
  }
  return { agentHookPrompt: 'all', agentHookConsent: next }
}

export function readAgentHookExclusions(settings: ConsentSettings): AgentHookConsentTarget[] {
  return hasValidAgentHookConsentFields(settings)
    ? AGENT_HOOK_CONSENT_TARGETS.filter((a) => readAgentHookConsent(settings, a) === 'declined')
    : []
}

export function readAgentHookConsent(
  settings: ConsentSettings,
  agent: AgentHookConsentTarget
): AgentHookConsentDecision | null {
  const consent = settings?.agentHookConsent
  const decision = isConsentRecord(consent) ? consent[agent] : undefined
  return decision === 'granted' || decision === 'declined' ? decision : null
}

export function withAgentHookConsent(
  current: AgentHookConsent | undefined,
  agents: readonly AgentHookConsentTarget[],
  decision: AgentHookConsentDecision
): AgentHookConsent {
  const next: AgentHookConsent = { ...current }
  for (const agent of agents) {
    next[agent] = decision
  }
  return next
}

export function withoutAgentHookConsent(
  current: AgentHookConsent | undefined,
  agents: readonly AgentHookConsentTarget[]
): AgentHookConsent {
  const next: AgentHookConsent = { ...current }
  for (const agent of agents) {
    delete next[agent]
  }
  return next
}

/** Keeps only known agents with a valid decision, for consent read from disk or the wire. */
export function parseAgentHookConsent(value: unknown): AgentHookConsent {
  const consent: AgentHookConsent = {}
  if (!isConsentRecord(value)) {
    return consent
  }
  for (const [agent, decision] of Object.entries(value)) {
    if (isAgentHookConsentTarget(agent) && (decision === 'granted' || decision === 'declined')) {
      consent[agent] = decision
    }
  }
  return consent
}

export function isAgentHookInstallFailure(status: AgentHookInstallStatus): boolean {
  return (
    Boolean(status.failureKind) ||
    status.state === 'error' ||
    (status.state === 'partial' && !status.managedHooksPresent)
  )
}

/** The route fields as read from disk or the wire: only a well-formed birth record and answer survive. */
export function parseAgentHookRoute(
  value: unknown
): Pick<AgentHookConsentGlobalSettings, 'agentHookAdmission' | 'agentHookPrompt'> {
  const settings: ConsentSettings = isConsentRecord(value) ? value : null
  const admission = settings?.agentHookAdmission
  const prompt = readAgentHookPrompt(settings)
  return {
    ...(admission?.version === 2 && admission.state === 'new'
      ? { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
      : {}),
    ...(prompt ? { agentHookPrompt: prompt } : {})
  }
}
