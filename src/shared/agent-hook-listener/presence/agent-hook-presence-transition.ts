import type { AgentHookEventPayload } from '../listener-event'
import {
  isSameAgentProcess,
  type AgentProcessPresence
} from '../../agent-status/process/agent-process-presence'
import { sameAgentStatusTerminalOwner } from '../../agent-status/identity/agent-status-terminal-owner'
import { hasSeparateHookSessionAdmission, readHookSessionContext } from '../pane-provider-session'
import { resolveAgentStatusIdentity } from '../../agent-status/identity/agent-status-identity'
import type { HookProcessVerdict } from './hook-process-root-evidence'
import {
  adoptsEventSession,
  isUnprovenSender,
  readReturningSession,
  retiresUnprovenRecord,
  standingAssociation,
  withdrawsFallback,
  withoutProvenProcess
} from './hook-presence-preview-rules'

/** Refuse before provider folds can mutate prompt, tool or child state. */
export function isInheritedHookStatus(
  incoming: AgentHookEventPayload,
  previous: AgentHookEventPayload | undefined,
  rootVerdict?: HookProcessVerdict
): boolean {
  const receivedAt =
    previous && 'receivedAt' in previous && typeof previous.receivedAt === 'number'
      ? previous.receivedAt
      : previous?.hostEvidenceObservedAt
  if (!previous || receivedAt === undefined || !sameAgentStatusTerminalOwner(previous, incoming)) {
    return false
  }
  const preview = previewHookPresence(incoming, previous, true, false, rootVerdict)
  if (preview.acquired) {
    return false
  }
  return resolveAgentStatusIdentity({
    existing: {
      agentType: previous.payload.agentType,
      state: previous.payload.state,
      updatedAt: receivedAt,
      restoredUnconfirmed: previous.restoredUnconfirmed,
      agentPresence: previous.providerSessionOnly ? undefined : preview.owner
    },
    incoming: incoming.payload.agentType,
    incomingProcess: incoming.agentPresence?.process,
    incomingSession: preview.statusAdmissionSession,
    now: Date.now()
  }).inheritedFromActivePane
}

/** Preview an existing association before admission; only the accepted event commits this result. */
export function previewHookPresence<T extends AgentHookEventPayload>(
  incoming: T,
  previous: AgentHookEventPayload | undefined,
  fromHook = true,
  retireBinding = false,
  rootVerdict?: HookProcessVerdict,
  /** The relay's pane binding for a root verdict, echoed on the owner it proves. */
  rootBinding?: string
) {
  const context = readHookSessionContext(incoming, fromHook)
  if (previous && !sameAgentStatusTerminalOwner(previous, incoming)) {
    previous = undefined
  }
  const exit = incoming.agentPresence?.ended === true
  const sender = incoming.agentPresence?.process
  const prior = previous?.agentPresence
  const withdrawn = fromHook && withdrawsFallback(incoming, prior, rootVerdict)
  // Why: the execution host proved this process is the pane's own agent, which outranks an
  // association that never proved a process, whatever its agent or session.
  const acquired = fromHook && rootVerdict === 'root' && !exit
  const recorded = standingAssociation(prior, { acquired, withdrawn })
  if (previous && recorded !== prior) {
    previous = { ...previous, agentPresence: recorded }
  }
  const recordedAgent = recorded?.agent
  const scopedSource = hasSeparateHookSessionAdmission(recordedAgent) ? recordedAgent : undefined
  let owner = recorded
  let statusAdmissionSession = context.statusAdmissionSession
  if (scopedSource && retireBinding && recorded) {
    owner = { ...recorded, session: undefined }
  } else if (
    fromHook &&
    recorded &&
    context.event.providerSession &&
    adoptsEventSession(recorded, incoming)
  ) {
    owner = { ...recorded, session: context.event.providerSession.id }
    statusAdmissionSession = context.event.providerSession.id
  }
  const previousBinding =
    previous && owner !== recorded ? { ...previous, agentPresence: owner } : previous
  let event = context.event
  // Partial hooks can omit the transcript even while Claude is still working.
  if (
    fromHook &&
    event.payload.harness === 'claude' &&
    previous?.providerSession?.transcriptPath &&
    previous.payload.agentType === event.payload.agentType &&
    event.providerSession?.id === previous.providerSession.id &&
    !event.providerSession.transcriptPath
  ) {
    const { transcriptPath } = previous.providerSession
    event = { ...event, providerSession: { ...event.providerSession, transcriptPath } }
  }
  if (acquired && event.agentPresence) {
    const { fallback: _fallback, ...proved } = event.agentPresence
    event = { ...event, agentPresence: rootBinding ? { ...proved, paneRoot: rootBinding } : proved }
  } else if (fromHook && !exit && isUnprovenSender(sender, recorded, rootVerdict)) {
    const paneIsOwned = readLiveOwner(previous) !== undefined
    event = withoutProvenProcess(event, sender, rootVerdict, paneIsOwned)
  }
  const refused =
    fromHook && !withdrawn && (rootVerdict === 'nested' || rootVerdict === 'competing')
  const retiring =
    fromHook &&
    exit &&
    rootVerdict === 'root' &&
    !previous?.providerSessionOnly &&
    retiresUnprovenRecord(recorded, incoming)
      ? recorded
      : undefined
  const session = context.event.providerSession?.id ?? retiring?.session
  const transitioned = retiring
    ? {
        ...context.event,
        payload: previous?.payload ?? incoming.payload,
        agentPresence: {
          ...incoming.agentPresence,
          agent: retiring.agent,
          ...(session ? { session } : {}),
          ...(rootBinding ? { paneRoot: rootBinding } : {}),
          ended: true as const
        }
      }
    : refused
      ? undefined
      : transitionHookPresence(
          event,
          previousBinding,
          fromHook,
          context.continuesOwnerSession,
          context.continuesFromSession
        )
  // A verified process-less continuation advances the owner's session for identity checks too.
  const next = transitioned?.agentPresence
  const continuesOwner =
    owner &&
    !owner.process &&
    context.continuesOwnerSession &&
    next &&
    !next.ended &&
    next.agent === owner.agent &&
    next.session === context.event.providerSession?.id
  return {
    ...context,
    owner: continuesOwner ? next : owner,
    statusAdmissionSession,
    acquired,
    transitioned,
    /** Only an admitted exit from the owner's process ends it; a carried retirement record does not. */
    exited: fromHook && transitioned?.agentPresence?.ended === true,
    returningProviderSession: fromHook
      ? readReturningSession(owner, scopedSource, incoming, statusAdmissionSession)
      : undefined
  }
}

/** The association a pane's own process still holds; a session-only row keeps none but a scoped one. */
function readLiveOwner(
  previous: AgentHookEventPayload | undefined
): AgentHookEventPayload['agentPresence'] {
  const recorded = previous?.agentPresence
  return recorded &&
    !recorded.ended &&
    (!previous?.providerSessionOnly || hasSeparateHookSessionAdmission(recorded.agent))
    ? recorded
    : undefined
}

/** Whether an end hook without a process comes from an owner without one, such as an agent in a sandbox. */
function endsProcesslessOwner(
  owner: AgentProcessPresence,
  incoming: AgentHookEventPayload
): boolean {
  const session = incoming.providerSession?.id
  return (
    !owner.process &&
    !incoming.agentPresence?.process &&
    owner.agent === incoming.agentPresence?.agent &&
    session !== undefined &&
    session === owner.session
  )
}

/** A pane has one owning agent; only the owner's own proven process, or its session when it has no
 *  process, can end it. */
function transitionHookPresence(
  incoming: AgentHookEventPayload,
  previous: AgentHookEventPayload | undefined,
  fromHook: boolean,
  continuesOwnerSession = false,
  continuesFromSession?: string
): AgentHookEventPayload | undefined {
  const recorded = previous?.agentPresence
  const sender = incoming.agentPresence?.process
  // Only admitted process-ending SessionEnd or host-proved exits mark ended; other SessionEnd events update status.
  const exit = incoming.agentPresence?.ended === true
  const owner = readLiveOwner(previous)
  if (!fromHook) {
    // Why: a terminal or inferred report proves no process or session, so it keeps the recorded
    // association as it is (suspended and retired ones too) and never names an owner itself.
    const kept = owner ?? (recorded?.ended ? recorded : undefined)
    return incoming.agentPresence === kept ? incoming : { ...incoming, agentPresence: kept }
  }
  const fromOwner = Boolean(owner?.process && sender && isSameAgentProcess(owner.process, sender))
  // Suspension blocks a replacement, never the owner's own process resuming.
  if (owner && (exit || fromOwner || !owner.suspended)) {
    if (exit) {
      return fromOwner || endsProcesslessOwner(owner, incoming)
        ? {
            ...incoming,
            payload: previous?.payload ?? incoming.payload,
            agentPresence: { ...owner, ended: true }
          }
        : undefined
    }
    if (fromOwner) {
      // The owner's own hook keeps how it was recorded: a fallback is never proved by itself.
      // Scoped-session agents keep their admitted root binding; relayed events carry the relay's owner verdict.
      const { suspended: _suspended, session: ownerSession, ...kept } = owner
      const session = hasSeparateHookSessionAdmission(owner.agent)
        ? ownerSession
        : incoming.connectionId
          ? (incoming.agentPresence?.session ?? ownerSession)
          : owner.agent === incoming.payload.agentType
            ? (incoming.providerSession?.id ?? ownerSession)
            : ownerSession
      return {
        ...incoming,
        agentPresence: { ...kept, ...incoming.agentPresence, ...(session ? { session } : {}) }
      }
    }
    // Without a recorded process, only an explicit continuation (Claude /clear or /resume)
    // replacing the owning session advances it; arbitrary hooks or another Claude clearing do not.
    const replacedSession =
      continuesFromSession ??
      (previous?.payload.agentType === owner.agent ? previous.providerSession?.id : undefined)
    if (
      !owner.process &&
      continuesOwnerSession &&
      (!incoming.connectionId || !incoming.agentPresence?.process) &&
      owner.agent === incoming.payload.agentType &&
      !hasSeparateHookSessionAdmission(owner.agent) &&
      owner.session !== undefined &&
      incoming.providerSession?.id &&
      incoming.providerSession.id !== owner.session &&
      replacedSession === owner.session
    ) {
      return {
        ...incoming,
        agentPresence: { ...owner, session: incoming.providerSession.id }
      }
    }
    // Why: nested agents inherit ORCA_PANE_KEY; their hooks update status, never ownership.
    return incoming.agentPresence === owner ? incoming : { ...incoming, agentPresence: owner }
  }
  if (exit) {
    return undefined
  }
  if (
    recorded?.ended &&
    recorded.process &&
    sender &&
    isSameAgentProcess(recorded.process, sender)
  ) {
    return undefined
  }
  const agent = incoming.agentPresence?.agent ?? incoming.payload.agentType
  if (!agent || agent === 'unknown') {
    return incoming.agentPresence ? { ...incoming, agentPresence: undefined } : incoming
  }
  const session = hasSeparateHookSessionAdmission(agent)
    ? agent === incoming.payload.agentType
      ? incoming.providerSession?.id
      : undefined
    : (incoming.agentPresence?.session ?? incoming.providerSession?.id)
  return {
    ...incoming,
    agentPresence: {
      ...incoming.agentPresence,
      agent,
      ...(sender ? { process: sender } : {}),
      ...(session ? { session } : {})
    }
  }
}
