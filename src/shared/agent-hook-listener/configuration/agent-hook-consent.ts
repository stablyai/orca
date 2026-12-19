import { AGENT_HOOK_CONSENT_ACTIVE } from './agent-hook-consent-switch'
import {
  AGENT_HOOK_TARGETS,
  isAgentHookTarget,
  type AgentHookInstallStatus,
  type AgentHookTarget
} from './agent-hook-types'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from './agent-status-hooks-setting'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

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

export { AGENT_HOOK_CONSENT_ACTIVE }

export type AgentHookRolloutArm = 'treatment' | 'control'
export type AgentHookConsentRolloutArm = AgentHookRolloutArm | 'unassigned'

/** Version 1 came from builds that still installed by default, so it proves nothing. */
export type AgentHookAdmission =
  | { version: 1; state: 'candidate' | 'new' }
  | { version: 2; state: 'new'; rolloutV1?: AgentHookRolloutArm }

export function agentHookBirthAdmission(rolloutV1: AgentHookRolloutArm): {
  readonly version: 2
  readonly state: 'new'
  readonly rolloutV1: AgentHookRolloutArm
} {
  return { version: 2, state: 'new', rolloutV1 }
}

export const AGENT_HOOK_BIRTH_ADMISSION = {
  version: 2,
  state: 'new',
  rolloutV1: 'treatment'
} as const

export function isKnownAgentHookAdmission(value: unknown): value is AgentHookAdmission {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const version = Reflect.get(value, 'version')
  const state = Reflect.get(value, 'state')
  if (version === 1 && (state === 'candidate' || state === 'new')) {
    return true
  }
  if (version !== 2 || state !== 'new') {
    return false
  }
  const rolloutV1 = Reflect.get(value, 'rolloutV1')
  return rolloutV1 === undefined || rolloutV1 === 'treatment' || rolloutV1 === 'control'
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

export function readAgentHookRolloutV1(settings: ConsentSettings): AgentHookConsentRolloutArm {
  const admission = settings?.agentHookAdmission
  if (admission?.version !== 2 || admission.state !== 'new') {
    return 'unassigned'
  }
  return admission.rolloutV1 === 'treatment' || admission.rolloutV1 === 'control'
    ? admission.rolloutV1
    : 'unassigned'
}

/** Only a profile born on a clean computer and assigned to treatment is asked; every other profile installs by default. */
export function isAgentHookConsentProfile(
  settings: ConsentSettings,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  return active && readAgentHookRolloutV1(settings) === 'treatment'
}

export function readAgentHookPrompt(settings: ConsentSettings): AgentHookPrompt | null {
  const prompt = settings?.agentHookPrompt
  return prompt === 'never' || prompt === 'all' ? prompt : null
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

/** Outside a consent profile every agent installs by default; inside one, only after Install or Install for all. */
export function isAgentHookInstallAllowed(
  settings: ConsentSettings,
  agent: string,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  if (!isAgentHookConsentProfile(settings, active) || !isAgentHookConsentTarget(agent)) {
    return true
  }
  const decision = readAgentHookConsent(settings, agent)
  return decision === 'granted' || (decision === null && readAgentHookPrompt(settings) === 'all')
}

export function isAgentHookInstallEnabled(
  settings: AgentStatusHooksSettings & ConsentSettings,
  agent: TuiAgent,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  return (
    isAgentStatusHooksEnabledForAgent(settings, agent) &&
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
  _active = AGENT_HOOK_CONSENT_ACTIVE
): T | (Omit<NonNullable<T>, 'agentHookAdmission'> & { agentHookAdmission: undefined }) {
  if (!settings || settings.agentHookAdmission === undefined) {
    return settings
  }
  return { ...settings, agentHookAdmission: undefined }
}

/** A paired client sends only the agents it decided; answers already on the host stay. */
export function agentHookConsentPatch(
  before: AgentHookConsent | undefined,
  update: unknown
): AgentHookConsentGlobalSettings {
  return update === undefined
    ? {}
    : { agentHookConsent: { ...before, ...parseAgentHookConsent(update) } }
}

export function readAgentHookConsent(
  settings: ConsentSettings,
  agent: AgentHookConsentTarget
): AgentHookConsentDecision | null {
  const decision = settings?.agentHookConsent?.[agent]
  return decision === 'granted' || decision === 'declined' ? decision : null
}

/** Only agents whose hooks or plugins edit user config need an answer. */
export function isAgentHookConsentGranted(settings: ConsentSettings, agent: string): boolean {
  return !isAgentHookConsentTarget(agent) || readAgentHookConsent(settings, agent) === 'granted'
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
  if (value === null || typeof value !== 'object') {
    return consent
  }
  for (const [agent, decision] of Object.entries(value)) {
    if (isAgentHookConsentTarget(agent) && (decision === 'granted' || decision === 'declined')) {
      consent[agent] = decision
    }
  }
  return consent
}

export function isAgentHookInstallFailure(
  status: Pick<AgentHookInstallStatus, 'state' | 'managedHooksPresent' | 'failureKind'>
): boolean {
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
  const settings: ConsentSettings = value !== null && typeof value === 'object' ? value : null
  const arm = readAgentHookRolloutV1(settings)
  const prompt = readAgentHookPrompt(settings)
  return {
    ...(arm !== 'unassigned' ? { agentHookAdmission: agentHookBirthAdmission(arm) } : {}),
    ...(prompt ? { agentHookPrompt: prompt } : {})
  }
}
