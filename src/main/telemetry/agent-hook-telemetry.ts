import {
  agentHookSettingsForOtherHost,
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission,
  readAgentHookAdmissionPhase,
  type AgentHookWriteTarget
} from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { agentKindToTuiAgent } from '../../shared/agent-status/identity/agent-kind'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import {
  agentHookBirthCheckResult,
  pendingAgentHookBirthProof
} from '../agent-hooks/installation/agent-hook-birth-proof'
import { agentHookHostSettings } from '../agent-hooks/installation/agent-hook-host-settings'
import { setAgentHookFailureSink } from '../agent-hooks/installation/agent-hook-failure-sink'
import { lastHookOutcome } from '../agent-hooks/installation/managed-agent-hook-status-report'
import type { Store } from '../persistence/loading-store/store'

type TrackHookEvent = <
  N extends 'agent_hook_setup_ended' | 'agent_hook_first_heard' | 'agent_hook_failed'
>(
  name: N,
  props: EventProps<N>
) => boolean

export type TerminalAgentStartHookContext = {
  settings: GlobalSettings | undefined
  host: NonNullable<EventProps<'agent_started'>['host']>
  launchAgent?: TuiAgent
  paneKey: string | null
  freshStart: boolean
}

let session: { store: Store; track: TrackHookEvent; isEnabled: () => boolean } | null = null
let unsubscribeAvailable: (() => void) | null = null
let firstStart: { paneKey: string; agent: AgentHookWriteTarget } | null = null
let firstStartChecked = false
const sentFailures = new Set<string>()

// Hot hook paths read only this reference; non-null exclusively while waiting for first heard.
export const firstHookHeardObserver: {
  onHook:
    | ((
        agentType: string | null | undefined,
        host: EventProps<'agent_hook_first_heard'>['host'],
        paneKey: string
      ) => void)
    | null
} = { onHook: null }

export function syncFirstHookHeardListener(): void {
  firstHookHeardObserver.onHook = null
  try {
    firstHookHeardObserver.onHook =
      session?.isEnabled() &&
      session.store.getSettings().telemetry?.agentHookMilestones?.firstHookHeard !== true
        ? handleFirstHookHeard
        : null
  } catch {
    // Settings read errors never reach telemetry startup or later listeners.
  }
}

export function bindAgentHookTelemetrySession(
  store: Store | null,
  trackEvent?: TrackHookEvent,
  onTelemetryAvailable?: (listener: () => void) => () => void,
  isEnabled: () => boolean = () => true
): void {
  unsubscribeAvailable?.()
  unsubscribeAvailable = null
  firstStart = null
  firstStartChecked = false
  sentFailures.clear()
  const current = store && trackEvent ? { store, track: trackEvent, isEnabled } : null
  session = current
  setAgentHookFailureSink(
    current
      ? (step, agent, reason, expectEnabled) => {
          if (
            expectEnabled !== undefined &&
            agent !== 'none' &&
            isAgentStatusHooksEnabledForAgent(current.store.getSettings(), agent) !== expectEnabled
          ) {
            return
          }
          const key = `${step}:${agent}:${reason}`
          if (
            !sentFailures.has(key) &&
            current.track('agent_hook_failed', { step, agent, reason })
          ) {
            sentFailures.add(key)
          }
        }
      : null
  )
  if (session) {
    unsubscribeAvailable = onTelemetryAvailable?.(syncFirstHookHeardListener) ?? null
  }
  syncFirstHookHeardListener()
}

export function agentHookProfile(settings: AgentStatusHooksSettings): 'new' | 'not_new' {
  const admission = readAgentHookAdmission(settings)
  return admission && admission.origin !== 'notice' ? 'new' : 'not_new'
}

export const agentHookSurface = (
  settings: Partial<Pick<GlobalSettings, 'agentDefaultSurface'>> | null | undefined
) => (settings?.agentDefaultSurface === 'chat' ? ('chat' as const) : ('terminal' as const))

export const agentHookState = (settings: AgentStatusHooksSettings, pendingBirthProof = false) =>
  pendingBirthProof || readAgentHookAdmissionPhase(settings) === 'waiting'
    ? ('waiting' as const)
    : isAgentStatusHooksEnabled(settings)
      ? ('on' as const)
      : ('off' as const)

export function buildTerminalAgentStartHookTelemetry(
  { settings, host, launchAgent, paneKey, freshStart }: TerminalAgentStartHookContext,
  agentKind: EventProps<'agent_started'>['agent_kind']
) {
  const tuiAgent = launchAgent ?? agentKindToTuiAgent(agentKind)
  const target = tuiAgent ? normalizeAgentHookWriteTarget(tuiAgent) : null
  if (!target || !tuiAgent) {
    return undefined
  }
  if (!settings) {
    return { props: { host }, firstStart: undefined }
  }
  const pending = host === 'local' && pendingAgentHookBirthProof() !== null
  const hostSettings =
    host === 'wsl'
      ? agentHookHostSettings(settings, true)
      : host === 'ssh'
        ? agentHookSettingsForOtherHost(settings)
        : settings
  const hooks =
    host === 'local' && (pending || readAgentHookAdmissionPhase(settings) === 'waiting')
      ? ('waiting' as const)
      : isAgentStatusHooksEnabledForAgent(hostSettings, tuiAgent)
        ? ('on' as const)
        : ('off' as const)
  const outcome = host === 'local' ? lastHookOutcome(target) : undefined
  const hook_setup = !outcome
    ? ('unknown' as const)
    : outcome.state === 'skipped'
      ? (outcome.skipReason ?? ('unknown' as const))
      : outcome.state
  return {
    props: {
      ...(pending ? {} : { hook_profile: agentHookProfile(settings) }),
      hooks,
      hook_setup,
      host
    },
    ...(host !== 'ssh' && hooks === 'on' && freshStart && paneKey
      ? { firstStart: { paneKey, agent: target } }
      : {})
  }
}

function persistMilestone(key: 'firstTerminalStartSeen' | 'firstHookHeard'): void {
  const telemetry = session?.store.getSettings().telemetry
  if (!telemetry || telemetry.agentHookMilestones?.[key] === true) {
    return
  }
  try {
    session?.store.updateSettings({
      telemetry: {
        ...telemetry,
        agentHookMilestones: { ...telemetry.agentHookMilestones, [key]: true }
      }
    })
  } catch (err) {
    console.warn(`[telemetry] failed to persist ${key} cursor`, err)
  }
}

export function recordAgentHookSetupEnded(
  store: Pick<Store, 'getSettings'>,
  outcome: EventProps<'agent_hook_setup_ended'>['outcome'],
  pendingBirthProof: boolean
): boolean {
  if (!session) {
    return false
  }
  try {
    const settings = store.getSettings()
    const state = agentHookState(settings, pendingBirthProof)
    const birthCheck =
      agentHookBirthCheckResult(store) ??
      (agentHookProfile(settings) === 'new'
        ? ({ check: 'new', check_reason: 'clean' } as const)
        : ({ check: 'pending' } as const))
    return session.track('agent_hook_setup_ended', {
      outcome,
      surface: agentHookSurface(settings),
      hooks: state === 'waiting' ? 'undecided' : state,
      ...birthCheck
    })
  } catch {
    return false
  }
}

export function noteFirstTerminalAgentStart(paneKey: string, agent: AgentHookWriteTarget): void {
  if (firstStartChecked || !session) {
    return
  }
  firstStartChecked = true
  try {
    if (session.store.getSettings().telemetry?.agentHookMilestones?.firstTerminalStartSeen) {
      return
    }
    firstStart = { paneKey, agent }
    persistMilestone('firstTerminalStartSeen')
  } catch (err) {
    console.warn('[telemetry] failed to persist firstTerminalStartSeen cursor', err)
  }
}

function handleFirstHookHeard(
  agentType: string | null | undefined,
  host: EventProps<'agent_hook_first_heard'>['host'],
  paneKey: string
): void {
  firstHookHeardObserver.onHook = null
  if (!session) {
    return
  }
  try {
    const settings = session.store.getSettings()
    if (settings.telemetry?.agentHookMilestones?.firstHookHeard === true) {
      return
    }
    const target = agentType ? normalizeAgentHookWriteTarget(agentType) : null
    const first_run =
      firstStart === null
        ? 'unknown'
        : paneKey === firstStart.paneKey && target === firstStart.agent
          ? 'yes'
          : 'no'
    if (
      session.track('agent_hook_first_heard', {
        agent: target ?? 'other',
        host,
        hook_profile: agentHookProfile(settings),
        first_run
      })
    ) {
      persistMilestone('firstHookHeard')
    }
  } catch {
    // Telemetry errors never reach hook ingestion.
  }
}
