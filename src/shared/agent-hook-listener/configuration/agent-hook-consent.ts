import {
  AGENT_HOOK_TARGETS,
  isAgentHookTarget,
  type AgentHookInstallStatus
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

export const AGENT_HOOK_CONSENT_TARGETS = [
  ...AGENT_HOOK_TARGETS,
  ...PLUGIN_AGENT_HOOK_CONSENT_TARGETS
] as const
export type AgentHookConsentTarget = (typeof AGENT_HOOK_CONSENT_TARGETS)[number]

export function isAgentHookConsentTarget(value: unknown): value is AgentHookConsentTarget {
  return (
    isAgentHookTarget(value) ||
    (typeof value === 'string' &&
      PLUGIN_AGENT_HOOK_CONSENT_TARGETS.some((agent) => agent === value))
  )
}

export type AgentHookConsentDecision = 'granted' | 'declined'

/** Sparse per-agent hook exclusions under master `'all'`. */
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
  /** Sparse per-agent hook exclusions under master `'all'`. */
  agentHookConsent?: AgentHookConsent
}

type ConsentSettings =
  | AgentHookConsentGlobalSettings
  | {
      agentHookAdmission?: AgentHookAdmission
      agentHookPrompt?: unknown
      agentHookConsent?: unknown
    }
  | null
  | undefined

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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const isDecision = (v: unknown): v is AgentHookConsentDecision =>
  v === 'granted' || v === 'declined'

export const hasValidAgentHookConsentFields = (s: unknown): boolean => {
  if (s === null || s === undefined) {
    return true
  }
  if (!isRecord(s)) {
    return false
  }
  const prompt = Reflect.get(s, 'agentHookPrompt')
  const consent = Reflect.get(s, 'agentHookConsent')
  return (
    (prompt === undefined || prompt === 'never' || prompt === 'all') &&
    (consent === undefined ||
      (isRecord(consent) &&
        Object.entries(consent).every(([k, d]) => isAgentHookConsentTarget(k) && isDecision(d))))
  )
}

export const isLocalAgentStatusHooksEnabled = (
  settings: AgentStatusHooksSettings & ConsentSettings,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean =>
  isAgentHookConsentProfile(settings, active)
    ? hasValidAgentHookConsentFields(settings) && readAgentHookPrompt(settings) === 'all'
    : isAgentStatusHooksEnabled(settings)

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

export const isAgentHookInstallEnabled = (
  settings: AgentStatusHooksSettings & ConsentSettings,
  agent: TuiAgent,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean =>
  isLocalAgentStatusHooksEnabled(settings, active) &&
  isTuiAgentEnabled(agent, settings?.disabledTuiAgents) &&
  isAgentHookInstallAllowed(settings, agent, active)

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

type OffPatch = Pick<AgentHookConsentGlobalSettings, 'agentHookPrompt' | 'agentHookConsent'>
export const agentHookMasterOnPatch = (): OffPatch => ({
  agentHookPrompt: 'all',
  agentHookConsent: {}
})
export const agentHookMasterOffPatch = () => ({ agentHookPrompt: 'never' }) as const
export const agentHookMasterOffPendingPatch = (
  agents: readonly AgentHookConsentTarget[] = AGENT_HOOK_CONSENT_TARGETS
): OffPatch => {
  const entries = agents.map((a) => [a, 'declined'] as const)
  return { agentHookPrompt: 'all', agentHookConsent: Object.fromEntries(entries) }
}

const declined = (
  cur: AgentHookConsent | undefined,
  omit?: ReadonlySet<AgentHookConsentTarget>
): AgentHookConsent =>
  isRecord(cur)
    ? Object.fromEntries(
        Object.entries(cur).filter(
          ([k, d]) => isAgentHookConsentTarget(k) && d === 'declined' && !omit?.has(k)
        )
      )
    : {}

export const replaceAgentHookExclusion = (
  cur: AgentHookConsent | undefined,
  agent: AgentHookConsentTarget,
  excluded: boolean
): AgentHookConsent => ({
  ...declined(cur, new Set([agent])),
  ...(excluded ? { [agent]: 'declined' as const } : {})
})

export type AgentHookMasterOffResults = {
  /** Every agent whose removal must be verified before master can settle to `'never'`. */
  pendingAgents: readonly AgentHookConsentTarget[]
  removedAgents: readonly AgentHookConsentTarget[]
  failedAgents: readonly AgentHookConsentTarget[]
  retainedSharedAgents?: readonly AgentHookConsentTarget[]
}

export function agentHookMasterOffPatchFromResults(
  cur: AgentHookConsent | undefined,
  res: AgentHookMasterOffResults
): OffPatch {
  if (
    !Array.isArray(res.pendingAgents) ||
    !hasValidAgentHookConsentFields({ agentHookConsent: cur })
  ) {
    return { agentHookPrompt: 'all', agentHookConsent: {} }
  }
  const curDeclined = declined(cur)
  const pending = new Set<AgentHookConsentTarget>([
    ...res.pendingAgents.filter(isAgentHookConsentTarget),
    ...(Object.keys(curDeclined) as AgentHookConsentTarget[])
  ])
  const explicitUnresolved = new Set<AgentHookConsentTarget>([
    ...res.failedAgents.filter(isAgentHookConsentTarget),
    ...(res.retainedSharedAgents ?? []).filter(isAgentHookConsentTarget)
  ])
  const removed = new Set<AgentHookConsentTarget>(
    res.removedAgents.filter((a) => isAgentHookConsentTarget(a) && !explicitUnresolved.has(a))
  )
  const unresolved = new Set<AgentHookConsentTarget>(explicitUnresolved)
  for (const agent of pending) {
    if (!removed.has(agent)) {
      unresolved.add(agent)
    }
  }
  const hasInvalidPending = res.pendingAgents.some((a) => !isAgentHookConsentTarget(a))
  if (!unresolved.size && !hasInvalidPending) {
    return { agentHookPrompt: 'never', agentHookConsent: {} }
  }
  const cleared = [...removed].map((a) => [a, 'declined'] as const)
  const agentHookConsent = { ...declined(cur, unresolved), ...Object.fromEntries(cleared) }
  return { agentHookPrompt: 'all', agentHookConsent }
}

export const readAgentHookExclusions = (settings: ConsentSettings): AgentHookConsentTarget[] =>
  hasValidAgentHookConsentFields(settings)
    ? AGENT_HOOK_CONSENT_TARGETS.filter((a) => readAgentHookConsent(settings, a) === 'declined')
    : []

export function readAgentHookConsent(
  settings: ConsentSettings,
  agent: AgentHookConsentTarget
): AgentHookConsentDecision | null {
  const decision = isRecord(settings?.agentHookConsent)
    ? settings.agentHookConsent[agent]
    : undefined
  return decision === 'granted' || decision === 'declined' ? decision : null
}

/** Keeps only known agents with a valid decision, for consent read from disk or the wire. */
export function parseAgentHookConsent(value: unknown): AgentHookConsent {
  const consent: AgentHookConsent = {}
  if (!isRecord(value)) {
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
  const settings: ConsentSettings = isRecord(value) ? value : null
  const admission = settings?.agentHookAdmission
  const prompt = readAgentHookPrompt(settings)
  return {
    ...(admission?.version === 2 && admission.state === 'new'
      ? { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
      : {}),
    ...(prompt ? { agentHookPrompt: prompt } : {})
  }
}
