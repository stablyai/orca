import type {
  AgentIdentityEvidence,
  AgentIdentityExecutionSnapshot,
  AgentIdentityResult
} from '../../../shared/agent-conversations/agent-identity-contracts'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionOwnerObservationIsLive } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'

function unknown<T>(): AgentIdentityEvidence<T> {
  return { state: 'unknown', value: null, origin: 'unknown', sourceObservedAt: null }
}

function known<T>(
  value: T,
  origin: AgentIdentityEvidence<T>['origin'],
  sourceObservedAt: number | null
): AgentIdentityEvidence<T> {
  return { state: 'known', value, origin, sourceObservedAt }
}

const safeReference = (value: string | undefined): value is string =>
  value !== undefined && /^[A-Za-z0-9_-]{1,200}$/.test(value)

const safeModel = (value: string | undefined): value is string =>
  value !== undefined &&
  /^[A-Za-z0-9][A-Za-z0-9._:/()[\]-]{0,255}$/.test(value) &&
  !value.includes('://') &&
  value !== 'default'

export function projectAgentIdentity(
  rootId: string,
  record: AgentSessionConversationView,
  runtimeId: string,
  observedAt: number,
  execution: AgentIdentityExecutionSnapshot | null
): AgentIdentityResult {
  const owner = record.ownerObservation
  const refusal =
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null
      ? 'other_execution_host'
      : !agentSessionOwnerObservationIsLive(owner)
        ? 'lease_not_live'
        : owner.ownerProcess?.runtime !== runtimeId
          ? 'owner_runtime_not_current'
          : owner.leaseDeadlineAt <= observedAt
            ? 'lease_expired'
            : execution?.fence !== record.currentFence
              ? 'current_child_not_observed'
              : null
  const live = refusal === null
  const fresh = (time: number) => Number.isFinite(time) && time >= 0 && time <= observedAt
  const reported =
    live &&
    execution?.reported &&
    fresh(execution.reported.observedAt) &&
    safeModel(execution.reported.model)
      ? execution.reported
      : null
  const applied =
    live &&
    execution?.applied &&
    fresh(execution.applied.observedAt) &&
    safeModel(execution.applied.model)
      ? execution.applied
      : null
  const selected = record.options?.model
  const launched = record.launchedAccount
  const account =
    live && launched?.fence === record.currentFence && safeReference(launched.accountId)
      ? known(launched.accountId, 'launched-account', null)
      : unknown<string>()
  const head = record.providerHandleChain.at(-1)
  const native =
    live &&
    head &&
    head.linkId === owner.provenHandleLinkId &&
    head.mintedAtFence <= record.currentFence &&
    fresh(head.observedAt) &&
    head.handle.agent === record.provider &&
    safeReference(head.handle.nativeId) &&
    ((record.provider === 'codex' && head.handle.transport === 'codex-app-server') ||
      (record.provider === 'claude' && head.handle.transport === 'claude-sdk'))
      ? known(
          { transport: head.handle.transport, agent: head.handle.agent, id: head.handle.nativeId },
          'owner-proven-native-handle',
          head.observedAt
        )
      : unknown<{ transport: string; agent: string; id: string }>()
  return {
    version: 1,
    kind: 'chat',
    orcaSessionId: `orca_session_id:${rootId}`,
    currentLineageSessionId: record.sessionId,
    runtimeId,
    hostId: record.location.executionHostId,
    workspaceId: record.location.workspaceId,
    engine: record.provider,
    observedAt,
    callerAttestation: 'not-provided',
    lease: {
      live,
      refusal,
      ownershipFence: record.currentFence,
      ownerObservedAt: owner.lastRenewedAt
    },
    model: {
      selected: safeModel(selected) ? known(selected, 'stored-option', null) : unknown<string>(),
      applied: applied
        ? known(applied.model, 'execution-handover', applied.observedAt)
        : unknown<string>(),
      reported: reported
        ? known(reported.model, 'provider-report', reported.observedAt)
        : unknown<string>(),
      confirmed: reported?.confirmed
        ? known(reported.model, 'provider-confirmed-report', reported.observedAt)
        : unknown<string>(),
      appliedInputId:
        applied && safeReference(applied.inputId ?? undefined) ? applied.inputId : null
    },
    account,
    nativeSession: native
  }
}
