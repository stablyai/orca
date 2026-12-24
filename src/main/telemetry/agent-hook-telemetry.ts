import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmissionPhase
} from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type {
  AgentHookFirstHeardHost,
  AgentHookFirstHeardProps,
  AgentHookFirstStartProps,
  AgentHookProfile,
  AgentHookSetup,
  AgentHookSetupEndedProps,
  AgentHookStartHost,
  AgentHookState,
  AgentHookSurface,
  AgentHookTelemetryAgent
} from '../../shared/telemetry/schemas/telemetry-agent-hook-event-schemas'
import { lastHookOutcome } from '../agent-hooks/installation/managed-agent-hook-status-report'
import type { Store } from '../persistence/loading-store/store'

type TrackHookEvent = {
  (name: 'agent_hook_first_start', props: AgentHookFirstStartProps): boolean
  (name: 'agent_hook_setup_ended', props: AgentHookSetupEndedProps): boolean
  (name: 'agent_hook_first_heard', props: AgentHookFirstHeardProps): boolean
}

type HookTelemetrySession = {
  store: Store
  track: TrackHookEvent
}

let session: HookTelemetrySession | null = null
let unsubscribeTelemetryAvailable: (() => void) | null = null
let firstTerminalStartPaneKey: string | null = null
let firstTerminalStartRecorded = false
let firstHookHeardSettledThisSession = false

export function bindAgentHookTelemetrySession(
  store: Store,
  trackEvent: TrackHookEvent,
  onTelemetryAvailable?: (listener: () => void) => () => void
): void {
  unsubscribeTelemetryAvailable?.()
  session = { store, track: trackEvent }
  firstTerminalStartPaneKey = null
  firstTerminalStartRecorded = false
  firstHookHeardSettledThisSession = false
  unsubscribeTelemetryAvailable = onTelemetryAvailable?.(onAgentHookTelemetryEnabled) ?? null
}

export function onAgentHookTelemetryEnabled(): void {
  if (session?.store.getSettings().telemetry?.agentHookMilestones?.firstHookHeard !== true) {
    firstHookHeardSettledThisSession = false
  }
}

export function agentHookProfile(settings: AgentStatusHooksSettings): AgentHookProfile {
  return readAgentHookAdmissionPhase(settings) !== null ? 'new' : 'not_new'
}

export function agentHookSurface(
  settings: Partial<Pick<GlobalSettings, 'agentDefaultSurface'>> | null | undefined
): AgentHookSurface {
  return settings?.agentDefaultSurface === 'chat' ? 'chat' : 'terminal'
}

export function agentHookState(
  settings: AgentStatusHooksSettings,
  pendingBirthProof = false
): AgentHookState {
  if (pendingBirthProof || readAgentHookAdmissionPhase(settings) === 'waiting') {
    return 'waiting'
  }
  return isAgentStatusHooksEnabled(settings) ? 'on' : 'off'
}

export function toAgentHookTelemetryAgent(
  agent: string | null | undefined
): AgentHookTelemetryAgent {
  if (!agent) {
    return 'other'
  }
  return normalizeAgentHookWriteTarget(agent) ?? 'other'
}

export function agentHookSetupForLaunch(
  host: AgentHookStartHost,
  agent: TuiAgent | null
): AgentHookSetup {
  if (host !== 'local' || !agent) {
    return 'unknown'
  }
  const target = normalizeAgentHookWriteTarget(agent)
  if (!target) {
    return 'unknown'
  }
  const outcome = lastHookOutcome(target)
  if (!outcome) {
    return 'unknown'
  }
  if (outcome.state === 'skipped') {
    return outcome.skipReason ?? 'unknown'
  }
  return outcome.state
}

export function agentHookStartHooksState(
  settings: AgentStatusHooksSettings,
  effectiveHostSettings: AgentStatusHooksSettings,
  host: AgentHookStartHost,
  agent: TuiAgent | null,
  pendingBirthProof: boolean
): AgentHookState {
  if (
    host === 'local' &&
    (pendingBirthProof || readAgentHookAdmissionPhase(settings) === 'waiting')
  ) {
    return 'waiting'
  }
  const enabled = agent
    ? isAgentStatusHooksEnabledForAgent(effectiveHostSettings, agent)
    : isAgentStatusHooksEnabled(effectiveHostSettings)
  return enabled ? 'on' : 'off'
}

export function recordAgentHookFirstStart(
  result: AgentHookFirstStartProps['result'],
  reason: AgentHookFirstStartProps['reason']
): boolean {
  if (!session) {
    return false
  }
  try {
    return session.track('agent_hook_first_start', { result, reason })
  } catch {
    return false
  }
}

export function recordAgentHookSetupEnded(
  store: Pick<Store, 'getSettings'>,
  outcome: AgentHookSetupEndedProps['outcome'],
  pendingBirthProof: boolean
): boolean {
  if (!session) {
    return false
  }
  try {
    const settings = store.getSettings()
    const undecided = pendingBirthProof || readAgentHookAdmissionPhase(settings) === 'waiting'
    const hooks: AgentHookSetupEndedProps['hooks'] = undecided
      ? 'undecided'
      : isAgentStatusHooksEnabled(settings)
        ? 'on'
        : 'off'
    return session.track('agent_hook_setup_ended', {
      outcome,
      surface: agentHookSurface(settings),
      hooks
    })
  } catch {
    return false
  }
}

export function noteFirstTerminalAgentStart(paneKey: string | null | undefined): void {
  if (firstTerminalStartRecorded || !session || !paneKey) {
    return
  }
  firstTerminalStartRecorded = true
  try {
    const telemetry = session.store.getSettings().telemetry
    if (telemetry?.agentHookMilestones?.firstTerminalStartSeen === true) {
      return
    }
    firstTerminalStartPaneKey = paneKey
    if (!telemetry) {
      return
    }
    session.store.updateSettings({
      telemetry: {
        ...telemetry,
        agentHookMilestones: {
          ...telemetry.agentHookMilestones,
          firstTerminalStartSeen: true
        }
      }
    })
  } catch (err) {
    console.warn('[telemetry] failed to persist first terminal start cursor', err)
  }
}

export function recordAgentHookFirstHeard(
  agentType: string | null | undefined,
  host: AgentHookFirstHeardHost,
  paneKey: string
): boolean {
  // Hot hook path: one boolean check once settled for this session.
  if (firstHookHeardSettledThisSession) {
    return false
  }
  firstHookHeardSettledThisSession = true
  if (!session) {
    return false
  }
  try {
    const settings = session.store.getSettings()
    const milestones = settings.telemetry?.agentHookMilestones
    if (milestones?.firstHookHeard === true) {
      return false
    }
    const first_run: AgentHookFirstHeardProps['first_run'] =
      firstTerminalStartPaneKey !== null
        ? paneKey === firstTerminalStartPaneKey
          ? 'yes'
          : 'no'
        : milestones?.firstTerminalStartSeen === true
          ? 'unknown'
          : 'no'
    const accepted = session.track('agent_hook_first_heard', {
      agent: toAgentHookTelemetryAgent(agentType),
      host,
      hook_profile: agentHookProfile(settings),
      first_run
    })
    if (!accepted) {
      return false
    }
    const telemetry = session.store.getSettings().telemetry
    if (telemetry) {
      try {
        session.store.updateSettings({
          telemetry: {
            ...telemetry,
            agentHookMilestones: {
              ...telemetry.agentHookMilestones,
              firstHookHeard: true
            }
          }
        })
      } catch (err) {
        console.warn('[telemetry] failed to persist first hook heard cursor', err)
      }
    }
    return true
  } catch {
    return false
  }
}
