import { watchOpenCodeContinuation } from '../../../telemetry/native-chat-switch-outcome'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionAgentSwitchFailureCause } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { resettleOpenStructuredAgentSessionConversation } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  commitProviderSwitchOnRecord,
  type createHostProviderSwitchHooks,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  filterSupportedSwitchOptions,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'
import { flushPendingModelChange } from './structured-agent-session-target-selection'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import {
  failSwitch,
  isIndependentTargetlessTurn,
  refusalFor,
  resolveQueuedStructuredAgentSessionTarget,
  switchLookupFailureCause
} from './structured-agent-session-queued-target-resolution'

type SettledLookup =
  | { state: 'resolved'; accountHome: AgentSessionAccountHome | null }
  | { state: 'failed'; cause?: AgentSessionAgentSwitchFailureCause }

type SwitchLookup = {
  flightKey: string
  clientMessageId: string
  session: StructuredAgentSessionHostSession
} & ({ state: 'pending' } | SettledLookup)

export async function releaseOutgoingAgent(
  ctx: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  { recovering = false, onlyIf }: { recovering?: boolean; onlyIf?: () => boolean } = {}
) {
  if (session.child) {
    await ctx.stopAgent(sessionId, {
      cause: 'evict',
      evictedBy: 'agent-switch',
      resting: true,
      ...(onlyIf ? { onlyIf } : {})
    })
  }
  if (ctx.deps.store.isSessionUnreadable?.(sessionId)) {
    return 'unreadable'
  }
  const latest = ctx.deps.store.getRecord(sessionId)
  if (
    !latest ||
    latest.rewind?.phase === 'prepared' ||
    latest.rewind?.phase === 'provider-succeeded' ||
    session.child !== null ||
    latest.lease.ownerProcess !== null ||
    latest.lease.claimStatus !== 'released' ||
    (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session, recovering))
  ) {
    return null
  }
  return latest
}

function switchTarget(
  deps: ProviderSwitchHostContext['deps'],
  r: AgentSessionRecord,
  session: StructuredAgentSessionHostSession,
  chosen: StructuredAgentSessionTargetSelection | undefined
): StructuredAgentSessionTargetSelection | undefined {
  if (chosen && chosen.agent !== r.provider) {
    return chosen
  }
  const status = deps.openCodeProfileStatus?.(r)
  if (status !== 'removed' && (status !== 'unknown' || session.child)) {
    return undefined
  }
  return {
    agent: r.provider,
    permissionMode: chosen?.permissionMode ?? r.permissionMode,
    options: { ...r.options, ...chosen?.options }
  }
}

export function createHostSwitchHandoverHooks(
  input: Parameters<typeof createHostProviderSwitchHooks>[0] & {
    wakeDelivery: (sessionId: string) => void
  }
) {
  const lookups = new Map<string, SwitchLookup>()
  const inFlight = new WeakMap<StructuredAgentSessionHostSession, Map<string, Promise<void>>>()
  let disposed = false
  const wakeIfCurrent = (sessionId: string, session: StructuredAgentSessionHostSession): void => {
    if (!disposed && input.sessions.get(sessionId) === session) {
      void input
        .serialize(sessionId, async () => {
          if (!disposed && input.sessions.get(sessionId) === session) {
            input.wakeDelivery(sessionId)
          }
        })
        .catch(() => {})
    }
  }
  const getContext = (): ProviderSwitchHostContext => ({
    ...input,
    readChildWork: input.clientDelivery.readChildWork,
    childWorkOpen: input.clientDelivery.childWorkOpen,
    readStopping: input.clientDelivery.readStopping,
    publish: (id, journal) => input.clientDelivery.subscribers.publish(id, journal),
    clearPromptSuggestion: (id) =>
      input.clientDelivery.subscribers.promptSuggestions.publish(id, null),
    publishWorkChanged: (id) => input.clientDelivery.publishGenerationEnded(id),
    now: () => input.deps.now?.() ?? Date.now()
  })
  const startLookup = (
    ctx: ProviderSwitchHostContext,
    sessionId: string,
    session: StructuredAgentSessionHostSession,
    clientMessageId: string,
    target: StructuredAgentSessionTargetSelection,
    flightKey: string
  ): 'stop' => {
    lookups.set(sessionId, { state: 'pending', flightKey, clientMessageId, session })
    const flights = inFlight.get(session) ?? new Map<string, Promise<void>>()
    inFlight.set(session, flights)
    if (!flights.has(flightKey)) {
      const settle = (next: SettledLookup) => {
        const cur = lookups.get(sessionId)
        if (cur?.state === 'pending' && cur.session === session && cur.flightKey === flightKey) {
          lookups.set(sessionId, { ...cur, ...next })
          wakeIfCurrent(sessionId, session)
        }
      }
      const flight = resolveQueuedStructuredAgentSessionTarget(ctx, sessionId, target)
        .then(
          (accountHome) => settle({ state: 'resolved', accountHome }),
          (err: unknown) => settle({ state: 'failed', cause: switchLookupFailureCause(err) })
        )
        .finally(() => {
          if (flights.get(flightKey) === flight) {
            flights.delete(flightKey)
          }
        })
      flights.set(flightKey, flight)
    }
    return 'stop'
  }

  return {
    switchForSubmission: async (
      sessionId: string,
      submission: AgentJournalSubmission
    ): Promise<'ready' | 'stop' | 'continue'> => {
      if (input.deps.store.isSessionUnreadable?.(sessionId)) {
        lookups.delete(sessionId)
        return 'stop'
      }
      const released =
        input.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      const session = released ? input.sessions.get(sessionId) : undefined
      let record = session ? input.deps.store.getRecord(sessionId) : null
      if (!session || !record) {
        return 'ready'
      }
      const explicitTarget = submission.targetSelection
      const explicitMeta = ps.isStructuredAgentSessionTargetSelection(explicitTarget)
        ? explicitTarget
        : undefined
      const admittedExternal = ps.isExternalStagedTarget(explicitMeta)
      const derived = explicitTarget === undefined
      const defTarget = input.deps.resolveDefaultTargetSelection
      const resolveDynamic = (r: AgentSessionRecord) =>
        derived
          ? r.stagedTargetSelection === undefined ||
            ps.isExternalStagedTarget(r.stagedTargetSelection)
            ? defTarget?.(r)
            : undefined
          : ps.isExternalStagedTarget(r.stagedTargetSelection)
            ? r.stagedTargetSelection
            : r.defaultSwitchDismissedAt === undefined && defTarget && !defTarget(r)
              ? undefined
              : explicitMeta
      let followDefault = true
      const dynamic = derived || admittedExternal
      const resolveTarget = (r: AgentSessionRecord) =>
        switchTarget(
          input.deps,
          r,
          session,
          dynamic && followDefault ? resolveDynamic(r) : explicitTarget
        )
      let target = resolveTarget(record)
      const ctx = getContext()
      if (
        derived &&
        target &&
        target.agent !== record.provider &&
        !(await isIndependentTargetlessTurn(ctx, sessionId, session, submission))
      ) {
        followDefault = false
        target = resolveTarget(record)
        if (!target) {
          return 'ready'
        }
      }
      if (!target) {
        await flushPendingModelChange(input, sessionId, session, record)
        return 'ready'
      }
      const retry = (): 'stop' => {
        lookups.delete(sessionId)
        wakeIfCurrent(sessionId, session)
        return 'stop'
      }
      if (derived) {
        const { state } = await readHostStructuredAgentSessionWork(
          { store: ctx.deps.store, sessions: ctx.sessions },
          sessionId,
          { kind: 'state' }
        )
        if (state.activeTurn !== null) {
          return 'ready'
        }
      }
      if (!session.child && record.lease.unreconciled && ctx.reconcileLeases) {
        await ctx.reconcileLeases(sessionId)
        await resettleOpenStructuredAgentSessionConversation(ctx.deps, sessionId, session)
        if (ctx.deps.store.isSessionUnreadable?.(sessionId)) {
          return 'stop'
        }
        const current = (await session.journal.reads.input({ kind: 'first-queued' })).submission
        if (current?.clientMessageId !== submission.clientMessageId) {
          return 'continue'
        }
        record = ctx.deps.store.getRecord(sessionId)
        if (!record) {
          return 'stop'
        }
        target = resolveTarget(record)
        if (!target) {
          await flushPendingModelChange(input, sessionId, session, record)
          return 'ready'
        }
      }
      const recovering = target.agent === record.provider
      if (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session, recovering)) {
        return 'stop'
      }
      const initialRefusal = refusalFor(ctx, record, target.agent)
      if (initialRefusal) {
        if (lookups.get(sessionId)?.clientMessageId === submission.clientMessageId) {
          lookups.delete(sessionId)
        }
        return failSwitch(ctx, sessionId, session, record, submission, target.agent, initialRefusal)
      }
      const mode = queuedPickPermissionMode(target.agent, target.permissionMode, record, ctx.deps)
      const flightKey = `${sessionId}:${target.agent}:${mode ?? ''}:${recovering ? (target.options?.model ?? '') : ''}`
      const existing = lookups.get(sessionId)
      if (
        existing?.session !== session ||
        existing.clientMessageId !== submission.clientMessageId ||
        existing.flightKey !== flightKey
      ) {
        return startLookup(ctx, sessionId, session, submission.clientMessageId, target, flightKey)
      }
      if (existing.state === 'pending') {
        return 'stop'
      }
      if (existing.state === 'failed' || !existing.accountHome) {
        lookups.delete(sessionId)
        const cause = existing.state === 'failed' ? existing.cause : 'noAccount'
        return failSwitch(ctx, sessionId, session, record, submission, target.agent, cause)
      }
      const latest = await releaseOutgoingAgent(ctx, sessionId, session, { recovering })
      if (latest === 'unreadable') {
        lookups.delete(sessionId)
        return 'stop'
      }
      if (!latest) {
        return 'stop'
      }
      if (dynamic || recovering) {
        const rechecked = resolveTarget(latest)
        if (!rechecked) {
          lookups.delete(sessionId)
          await flushPendingModelChange(input, sessionId, session, latest)
          return 'ready'
        }
        const recheckedMode = queuedPickPermissionMode(
          rechecked.agent,
          rechecked.permissionMode,
          latest,
          ctx.deps
        )
        if (
          rechecked.agent !== target.agent ||
          recheckedMode !== mode ||
          (recovering && rechecked.options?.model !== target.options?.model)
        ) {
          return retry()
        }
        target = rechecked
      }
      if (!recovering && target.agent === latest.provider) {
        lookups.delete(sessionId)
        await flushPendingModelChange(input, sessionId, session, latest)
        return 'ready'
      }
      const latestRefusal = refusalFor(ctx, latest, target.agent)
      if (latestRefusal) {
        lookups.delete(sessionId)
        return failSwitch(ctx, sessionId, session, latest, submission, target.agent, latestRefusal)
      }
      const permissionMode = queuedPickPermissionMode(
        target.agent,
        target.permissionMode,
        latest,
        ctx.deps
      )
      if (permissionMode !== mode) {
        return retry()
      }
      lookups.delete(sessionId)
      const opts = filterSupportedSwitchOptions(ctx.deps.agents, target.agent, target.options)
      const st = latest.stagedTargetSelection
      const stExt = ps.isExternalStagedTarget(st)
      const match =
        st !== undefined && ps.structuredTargetSelectionsEqual({ ...target, options: opts }, st)
      const changedBy = admittedExternal
        ? (stExt ? st : explicitMeta)?.changedBy
        : match && (derived ? stExt : !stExt)
          ? st.changedBy
          : undefined
      const updated = await commitProviderSwitchOnRecord(ctx, sessionId, session, latest, {
        provider: target.agent,
        accountHome: existing.accountHome,
        options: opts,
        permissionMode,
        pickedPermissionMode: target.permissionMode,
        clientMessageId: submission.clientMessageId,
        source: dynamic ? 'default-follow' : undefined,
        ...(changedBy && { changedBy })
      })
      if (updated && recovering) {
        watchOpenCodeContinuation(updated, submission.queuedMessageId ?? submission.clientMessageId)
      }
      return updated ? 'ready' : retry()
    },
    clearSession: (sessionId: string) => void lookups.delete(sessionId),
    dispose: () => {
      disposed = true
      lookups.clear()
    }
  }
}
