import {
  structuredAgentSessionChildOwesWakeUp,
  type OutgrownAccountSwitchOutcome
} from '../recovery/structured-agent-session-outgrown-child'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { UnsentSendHold } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionStartFlights } from '../startup/structured-agent-session-start-flight'
import type { StructuredAgentSessionEvictedBy } from '../termination/structured-agent-session-stop-cause'
import type { StructuredAgentSessionDeliveryOrder } from './structured-agent-session-delivery-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentSessionFailureWordsContext } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { asksRefusedModel } from '#shared/agent-session/options/model-catalog/model-id-label'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import type { JournalWorkReader } from '../../agent-session-journal/current-work/journal-work-read'
import type { StructuredAgentSessionRanRecorder } from '../options/structured-agent-session-ran-options'
import type { StructuredAgentSessionTurnContext } from '../structured-agent-session-turn-context'
import type { StructuredAgentSessionAcquireAborts } from '../startup/structured-agent-session-acquire-aborts'
import type { StructuredAgentSessionStartClaim } from '../startup/structured-agent-session-agent-start'
import type { StructuredAgentSessionStartReadiness } from '../startup/structured-agent-session-start-readiness'
import type {
  AdmittedMessage,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'

export type StructuredAgentSessionDeliveryLoopDeps = {
  startFlights: Pick<StructuredAgentSessionStartFlights, 'get' | 'has'>
  activityChanged: (sessionId: string) => void
  onWake: (sessionId: string) => void
  onParked: (sessionId: string) => void
  deliveryOrder: StructuredAgentSessionDeliveryOrder
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  adapter: StructuredAgentSessionAdapter
  agents: StructuredAgentRegistry
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  /** Track from enqueue so quit drains any child the start may create. */
  trackStart: <T>(start: Promise<T>) => Promise<T>
  startProviderChild: (
    sessionId: string,
    submission: Pick<AgentJournalSubmission, 'clientMessageId' | 'origin' | 'queuedMessageId'>
  ) => Promise<StructuredAgentSessionStartClaim>
  /** Retire mismatched login/permission children under serialization. */
  retireOutgrownChild: (
    sessionId: string,
    continuingId?: string,
    next?: AgentJournalSubmission
  ) => Promise<OutgrownAccountSwitchOutcome>
  waitForIngress: (sessionId: string) => Promise<boolean>
  /** Re-check account selection at handover so a switch after prepare moves the send. */
  childOnOtherAccount?: (sessionId: string, next: AgentJournalSubmission) => Promise<boolean>
  /** Switches the chat to a submission's picked agent before handing it over. */
  switchForSubmission: (
    sessionId: string,
    submission: AgentJournalSubmission
  ) => Promise<'ready' | 'stop' | 'continue'>
  /** Clears pending provider handoff after the new harness accepts a turn. */
  clearProviderHandoff?: (sessionId: string) => Promise<void>
  onMessageAdmitted?: (message: AdmittedMessage) => void
  immediatePermission?: (sessionId: string) => AgentChatPermissionChoice | null
  stopPermissionTransitionChild?: (
    sessionId: string,
    evictedBy: StructuredAgentSessionEvictedBy,
    next: AgentJournalSubmission,
    onlyIf?: () => boolean
  ) => Promise<void>
  /** Versioned wake barrier for continuations waiting on background work before replacement. */
  permissionReplacementWait: {
    version: (sessionId: string) => number
    wait: (sessionId: string, sinceVersion: number, signal?: AbortSignal) => Promise<void>
  }
  retainedWork: (sessionId: string, continuingId: string) => Promise<boolean>
  /** `due`: this chat's tools changed since its child launched and it owes no work (see
   *  `launchToolsRefreshDue`), so the input needs a child that has them; `pending`: it does, but
   *  the kept child's replay isn't durable yet, so the input reaches neither child for now. */
  launchToolsRefreshDue: (sessionId: string, continuingId: string) => Promise<LaunchToolsRefresh>
  readiness: (
    sessionId: string,
    child: StructuredAgentSessionProviderChildIdentity
  ) => StructuredAgentSessionStartReadiness | null
  conversationFence: (sessionId: string) => number
  /** Settle sends covered by partial close; later sends remain eligible. False means settlement failed. */
  closeWhatTheUserClosed: (sessionId: string) => Promise<boolean>
  failureTextContext: (sessionId: string) => Promise<AgentSessionFailureWordsContext>
  logger: StructuredAgentSessionLogger
  record: (sessionId: string) => AgentSessionRecord | null
  currentWork: (sessionId: string) => Promise<StructuredAgentSessionObservedWork | null>
  readWork: (sessionId: string) => JournalWorkReader
  /** Publish row-free changes in current work. */
  workChanged: (sessionId: string) => void
  handoverBegan: (sessionId: string, send: AgentJournalSubmission) => void
  holdClosedInput: (
    sessionId: string,
    clientMessageId: string,
    fence: number,
    cause: UnsentSendHold['cause']
  ) => Promise<void>
  settleLeftovers: (sessionId: string, owner: () => void) => Promise<void>
  readChildWork: (sessionId: string) => readonly AgentChildWorkView[] | undefined
  childWorkOpen: (sessionId: string) => boolean
  stopping: (sessionId: string) => Promise<boolean>
  now: () => number
  acquireAborts: Pick<StructuredAgentSessionAcquireAborts, 'begin'>
  recordRanOptions: StructuredAgentSessionRanRecorder
  turnContext?: StructuredAgentSessionTurnContext | undefined
  /** Snapshots the workspace before a new top-level turn starts so rewind can restore files. */
  captureTurnBaseline?: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    skipSnapshot?: boolean
  ) => Promise<void>
}

export type LaunchToolsRefresh = 'due' | 'not-due' | 'pending'

/**
 * `launchTools.outdated` (no I/O) says Orca wrote some tools a chat may use since its child launched;
 * only `changed` says they are this chat's, so an edit to tools it doesn't get never restarts it.
 * Owed work is read once, and only when a refresh could follow.
 */
export function launchToolsRefreshDue(
  launchTools:
    | {
        outdated: (sessionId: string) => boolean
        changed: (sessionId: string) => Promise<boolean>
      }
    | undefined,
  owesWork: (sessionId: string, continuingId: string) => Promise<boolean>,
  /** See `StructuredAgentSessionAdapter.keptLaunchOutgrown`. */
  keptLaunchOutgrown: (
    sessionId: string,
    toolsOutdated: boolean,
    owesWork: () => Promise<boolean>
  ) => boolean | 'pending' | undefined | Promise<boolean | 'pending' | undefined>
): (sessionId: string, continuingId: string) => Promise<LaunchToolsRefresh> {
  return async (sessionId, continuingId) => {
    let owed: Promise<boolean> | undefined
    const owes = () => (owed ??= owesWork(sessionId, continuingId))
    const outdated = launchTools?.outdated(sessionId) === true
    const kept = await keptLaunchOutgrown(sessionId, outdated, owes)
    if (kept === 'pending') {
      return 'pending'
    }
    const outgrown = kept === true
    const due =
      kept !== false &&
      (outgrown || outdated) &&
      !(await owes()) &&
      (outgrown || (await launchTools?.changed(sessionId)) === true)
    return due ? 'due' : 'not-due'
  }
}

/** An agent that refused this model makes way for a newer one once its work is done and a kept one's output is saved. */
export async function refusedCliRefresh(
  { adapter, sessions }: Pick<StructuredAgentSessionDeliveryLoopDeps, 'adapter' | 'sessions'>,
  sessionId: string,
  options: AgentJournalSubmission['options'],
  owesWork: () => Promise<boolean>,
  onReplay?: (replay: Promise<void>) => void
): Promise<LaunchToolsRefresh> {
  const { child, params } = sessions.get(sessionId) ?? {}
  if (!child || !params || child.close || !asksRefusedModel(child.refusedModels, options)) {
    return 'not-due'
  }
  const chat = { sessionId, provider: params.provider }
  const newer = await adapter.newerCliInstalled?.(chat, { version: child.refusedCliVersion })
  if (!newer || (newer === 'unknown' && (await owesWork()))) {
    return 'not-due'
  }
  const replay = adapter.pendingReplay?.(sessionId)
  if (replay) {
    onReplay?.(replay)
    return 'pending'
  }
  const kept = await adapter.keptLaunchOutgrown?.(sessionId, true, owesWork)
  return kept === 'pending' || kept === false || (await owesWork()) ? 'pending' : 'due'
}

/** Combined pre-write launch refresh check for changed tools or an upgraded CLI. */
export async function launchRefreshDue(
  deps: Pick<
    StructuredAgentSessionDeliveryLoopDeps,
    'sessions' | 'adapter' | 'retainedWork' | 'launchToolsRefreshDue'
  >,
  sessionId: string,
  continuingId: string,
  options: AgentJournalSubmission['options']
): Promise<LaunchToolsRefresh> {
  const tools = (await deps.launchToolsRefreshDue?.(sessionId, continuingId)) ?? 'not-due'
  if (tools !== 'not-due') {
    return tools
  }
  const owes = async () => (await deps.retainedWork?.(sessionId, continuingId)) === true
  const refused = await refusedCliRefresh(deps, sessionId, options, owes)
  if (refused !== 'not-due') {
    return refused
  }
  const child = deps.sessions.get(sessionId)?.child
  if (!child || child.phase !== 'ready' || child.close || !deps.adapter.requiresCliUpgradeRestart) {
    return 'not-due'
  }
  const outdated = await deps.adapter.requiresCliUpgradeRestart(sessionId, child.fence, owes)
  return outdated === 'pending' ? 'pending' : outdated === true ? 'due' : 'not-due'
}

export function structuredAgentSessionPermissionRequiresAcquisition(
  adapter: Pick<
    StructuredAgentSessionAdapter,
    'permissionModeRequiresAcquisition' | 'runningPermissionMode'
  >,
  sessionId: string,
  childPermissionMode: AgentChatPermissionChoice | undefined,
  mode: AgentChatPermissionChoice
): boolean {
  const adapterDecision = adapter.permissionModeRequiresAcquisition?.(sessionId, mode)
  if (adapterDecision !== undefined) {
    return adapterDecision
  }
  if (childPermissionMode === undefined || mode === childPermissionMode) {
    return false
  }
  const running = adapter.runningPermissionMode?.(sessionId)
  return running === undefined || mode !== running
}

/** True when a settled background task still owes the agent a follow-up turn before replacement. */
export async function structuredAgentSessionChildOwesPermissionFollowUp(
  deps: Pick<StructuredAgentSessionDeliveryLoopDeps, 'agents' | 'readChildWork' | 'readWork'>,
  sessionId: string,
  provider: StructuredAgentSessionHostSession['params']['provider']
): Promise<boolean> {
  if ((deps.agents.definition(provider)?.wakesOnBackgroundExit ?? 'none') === 'none') {
    return false
  }
  const childWork = deps.readChildWork(sessionId)
  if (!childWork?.some((work) => work.settledAt !== undefined)) {
    return false
  }
  const { newestTurnCompletedAt } = await deps.readWork(sessionId)({ kind: 'child-work' })
  return structuredAgentSessionChildOwesWakeUp(newestTurnCompletedAt, deps.readChildWork(sessionId))
}

/** Synchronous last-instant replacement guard re-checking work, unverifiability, and owed wake-ups. */
export async function capturePermissionReplacementGuard(
  deps: Pick<
    StructuredAgentSessionDeliveryLoopDeps,
    'adapter' | 'agents' | 'childWorkOpen' | 'readChildWork' | 'readWork'
  >,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  binding: NonNullable<StructuredAgentSessionHostSession['child']>,
  liveWorkBlocks: () => boolean
): Promise<() => boolean> {
  const checkFollowUp =
    (deps.agents.definition(session.params.provider)?.wakesOnBackgroundExit ?? 'none') !== 'none'
  const newestTurnCompletedAt = checkFollowUp
    ? (await deps.readWork(sessionId)({ kind: 'child-work' })).newestTurnCompletedAt
    : undefined
  const unchanged = unchangedStructuredAgentSessionChild(session, binding)
  return () =>
    unchanged() &&
    !liveWorkBlocks() &&
    deps.adapter.permissionReplacementUnverifiable?.(sessionId) !== true &&
    (!checkFollowUp ||
      !structuredAgentSessionChildOwesWakeUp(newestTurnCompletedAt, deps.readChildWork(sessionId)))
}

/** How long a send waits for an outgrown kept child's replay to be durable before it fails. */
const TOOLS_REFRESH_HOLD_MS = 30_000
const TOOLS_REFRESH_RECHECK_MS = 250

/** Asks again until the answer isn't `pending`, within the bound; the last answer is returned. */
export async function awaitToolsRefresh(
  refresh: () => Promise<LaunchToolsRefresh>,
  signal: AbortSignal | undefined
): Promise<LaunchToolsRefresh> {
  const until = Date.now() + TOOLS_REFRESH_HOLD_MS
  let answer = await waitForPromiseWithSignal(refresh(), signal)
  while (answer === 'pending' && Date.now() < until) {
    await waitForPromiseWithSignal(
      new Promise((resolve) => setTimeout(resolve, TOOLS_REFRESH_RECHECK_MS)),
      signal
    )
    answer = await waitForPromiseWithSignal(refresh(), signal)
  }
  return answer
}
