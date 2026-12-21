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
import {
  nativeChatPreferenceFor,
  type NativeChatDefaultSettings
} from '../../agent-launch/choices/structured-native-chat-launch-route'
import { isLocalStructuredChatAgent } from '../../agent-session/capabilities/local-structured-agent-ids'

export const PLUGIN_AGENT_HOOK_TARGETS = [
  'opencode',
  'opencode2',
  'pi',
  'omp',
  'prime-agent',
  'mimo-code'
] as const
export type PluginAgentHookTarget = (typeof PLUGIN_AGENT_HOOK_TARGETS)[number]
export const AGENT_HOOK_WRITE_TARGETS = [
  ...AGENT_HOOK_TARGETS,
  ...PLUGIN_AGENT_HOOK_TARGETS
] as const
export type AgentHookWriteTarget = (typeof AGENT_HOOK_WRITE_TARGETS)[number]

const AGENT_HOOK_WRITE_TARGETS_BY_ID: ReadonlyMap<string, AgentHookWriteTarget> = new Map(
  AGENT_HOOK_WRITE_TARGETS.map((target) => [target, target])
)

export function normalizeAgentHookWriteTarget(agent: string): AgentHookWriteTarget | null {
  return (
    AGENT_HOOK_WRITE_TARGETS_BY_ID.get(agent === 'claude-agent-teams' ? 'claude' : agent) ?? null
  )
}

export type AgentHookConsentDecision = 'granted' | 'declined'

/** Per-agent answer to "Install hooks for <agent>?"; a missing agent has not been asked. */
export type AgentHookConsent = Partial<Record<AgentHookTarget, AgentHookConsentDecision>>

// Keep the consent surfaces off until all execution hosts can enforce admission.
export const AGENT_HOOK_CONSENT_ACTIVE = false

export type AgentHookAdmissionPhase = 'waiting' | 'awaiting_launch' | 'settled'

/** Versions 1 and 2 came from earlier builds and follow main's automatic behavior. */
export type AgentHookAdmission =
  | { version: 1; state: 'candidate' | 'new' }
  | { version: 2; state: 'new' }
  | { version: 3; phase: AgentHookAdmissionPhase }

export const AGENT_HOOK_BIRTH_ADMISSION = { version: 3, phase: 'waiting' } as const

/** Keeps only a well-formed v3 admission record read from disk or the wire. */
export function parseAgentHookAdmission(
  value: unknown
): { version: 3; phase: AgentHookAdmissionPhase } | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  const version: unknown = Reflect.get(value, 'version')
  const phase: unknown = Reflect.get(value, 'phase')
  return version === 3 &&
    (phase === 'waiting' || phase === 'awaiting_launch' || phase === 'settled')
    ? { version: 3, phase }
    : undefined
}

/** Reads a well-formed v3 admission phase; old, absent, and malformed records return null. */
export function readAgentHookAdmissionPhase(
  settings: ConsentSettings
): AgentHookAdmissionPhase | null {
  return parseAgentHookAdmission(settings?.agentHookAdmission)?.phase ?? null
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

export type AgentHookWriteSettings =
  | (AgentStatusHooksSettings & AgentHookConsentGlobalSettings & NativeChatDefaultSettings)
  | null
  | undefined

/** Shared write gate for native v3 profiles; old, absent, malformed, and other-host records follow main. */
export function isAgentHookWriteAllowed(settings: AgentHookWriteSettings, agent: string): boolean {
  const phase = readAgentHookAdmissionPhase(settings)
  const target = phase === null ? null : normalizeAgentHookWriteTarget(agent)
  if (phase === null || !target) {
    return true
  }
  if (phase === 'waiting' || !isAgentStatusHooksEnabledForAgent(settings, target)) {
    return false
  }
  return isLocalStructuredChatAgent(target) ? !nativeChatPreferenceFor(settings, target) : true
}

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

/** Outside a consent profile every agent installs by default; inside one, only after Install or Install for all. */
export function isAgentHookInstallAllowed(
  settings: ConsentSettings,
  agent: string,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  if (!isAgentHookConsentProfile(settings, active) || !isAgentHookTarget(agent)) {
    return true
  }
  const decision = readAgentHookConsent(settings, agent)
  return decision === 'granted' || (decision === null && readAgentHookPrompt(settings) === 'all')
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
  if (
    !settings ||
    (!isAgentHookConsentProfile(settings, active) && readAgentHookAdmissionPhase(settings) === null)
  ) {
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
  agent: AgentHookTarget
): AgentHookConsentDecision | null {
  const decision = settings?.agentHookConsent?.[agent]
  return decision === 'granted' || decision === 'declined' ? decision : null
}

/** Only agents whose hooks edit user config need an answer; per-launch plugins (OpenCode, pi) do not. */
export function isAgentHookConsentGranted(settings: ConsentSettings, agent: string): boolean {
  return !isAgentHookTarget(agent) || readAgentHookConsent(settings, agent) === 'granted'
}

export function withAgentHookConsent(
  current: AgentHookConsent | undefined,
  agents: readonly AgentHookTarget[],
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
  agents: readonly AgentHookTarget[]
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
    if (isAgentHookTarget(agent) && (decision === 'granted' || decision === 'declined')) {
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
  const settings: ConsentSettings = value !== null && typeof value === 'object' ? value : null
  const admission = settings?.agentHookAdmission
  const v3Admission = parseAgentHookAdmission(admission)
  const prompt = readAgentHookPrompt(settings)
  return {
    ...(v3Admission
      ? { agentHookAdmission: v3Admission }
      : admission?.version === 2 && admission.state === 'new'
        ? { agentHookAdmission: { version: 2, state: 'new' } as const }
        : {}),
    ...(prompt ? { agentHookPrompt: prompt } : {})
  }
}
