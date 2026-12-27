import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  awaitToolsRefresh,
  type LaunchToolsRefresh,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type { StructuredAgentSessionStartClaim } from '../startup/structured-agent-session-agent-start'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import type {
  StructuredAgentSessionAcquireReason,
  StructuredAgentSessionAdmitHostInput,
  StructuredAgentSessionInputAdmission
} from './structured-agent-session-input-admission'
import type { JournalWorkAnswer } from '../../agent-session-journal/current-work/journal-work-read'
import { structuredAgentSessionChildOwesWakeUp } from '../recovery/structured-agent-session-outgrown-child'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'

export async function accountSwitchRefreshDue(
  deps: Pick<StructuredAgentSessionDeliveryLoopDeps, 'childOnOtherAccount' | 'retainedWork'>,
  sessionId: string,
  next: AgentJournalSubmission,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted || !deps.childOnOtherAccount) {
    return false
  }
  try {
    const other = await waitForPromiseWithSignal(deps.childOnOtherAccount(sessionId, next), signal)
    if (!other || signal?.aborted) {
      return false
    }
    const retained = deps.retainedWork
      ? await waitForPromiseWithSignal(deps.retainedWork(sessionId, next.clientMessageId), signal)
      : false
    return retained !== true
  } catch (error) {
    if (signal?.aborted) {
      return false
    }
    throw error
  }
}

export function createFreshInputAdmission(
  deps: StructuredAgentSessionDeliveryLoopDeps,
  sessionId: string,
  next: AgentJournalSubmission,
  getBinding: () => StructuredAgentSessionProviderChild,
  validate: (signal?: AbortSignal) => Promise<void>,
  toolsRefresh: () => Promise<LaunchToolsRefresh>
): StructuredAgentSessionAdmitHostInput {
  return async (enqueue, signal, prepare, kind = 'fresh') => {
    let admission: StructuredAgentSessionInputAdmission | undefined
    const invoked = deps.serialize(sessionId, async () => {
      await validate(signal)
      const body = kind === 'fresh' ? await prepare(getBinding().fence) : undefined
      await validate(signal)
      const mode = deps.immediatePermission?.(sessionId)
      if (
        mode &&
        (deps.adapter.permissionModeRequiresAcquisition?.(sessionId, mode) ??
          mode !== getBinding().permissionMode)
      ) {
        return { kind: 'acquire' as const, reason: 'permission' as const }
      }
      // A new turn after Orca changed the bot's tools starts a child that has them; a send that
      // joins work still owed goes to this child with the tools it has.
      // Pending too: an outgrown kept child gets no input until it can be replaced.
      if ((await toolsRefresh()) !== 'not-due') {
        return { kind: 'acquire' as const, reason: 'tools' as const }
      }
      const retained = await deps.retainedWork?.(sessionId, next.clientMessageId)
      if (retained !== true && (await deps.childOnOtherAccount?.(sessionId, next))) {
        return { kind: 'acquire' as const, reason: 'account' as const }
      }
      await validate(signal)
      admission = enqueue(mode ?? 'own', retained === true, body)
      return admission
    })
    try {
      return await waitForPromiseWithSignal(invoked, signal)
    } catch (error) {
      // Enqueue is synchronous; Promise delivery must not turn an actual write into a withdrawal.
      if (admission?.kind === 'sent') {
        return admission
      }
      await validate(signal)
      throw error
    }
  }
}

type ContinuationStopSession = Pick<
  StructuredAgentSessionHostSession,
  'child' | 'lastEndedChild' | 'operationalRevision'
> & {
  journal: Pick<StructuredAgentSessionHostSession['journal'], 'cursor' | 'physicalCursor'>
}

const MAX_TOOLS_STOP_VETOES = 3
const TOOLS_STOP_VETO_RETRY_MS = 50

type InputContinuationStep =
  | { kind: 'no-replacement' }
  | { kind: 'vetoed' }
  | { kind: 'claim'; claim: StructuredAgentSessionStartClaim }

/** Past the hold a replay stays acked, so only `'due'` (never `'pending'`) replaces a child. */
async function continuationRequiresAcquire(input: {
  deps: Pick<StructuredAgentSessionDeliveryLoopDeps, 'immediatePermission' | 'adapter'>
  sessionId: string
  binding: Pick<StructuredAgentSessionProviderChild, 'permissionMode'>
  reason: StructuredAgentSessionAcquireReason
  toolsRefresh: () => Promise<LaunchToolsRefresh>
  accountDue: (signal?: AbortSignal) => Promise<boolean>
  signal?: AbortSignal
}): Promise<boolean> {
  if (input.reason === 'tools') {
    return (await input.toolsRefresh()) === 'due'
  }
  if (input.reason === 'account') {
    return input.accountDue(input.signal)
  }
  if (input.reason === 'replaced') {
    return true
  }
  const latest = input.deps.immediatePermission?.(input.sessionId)
  return (
    (input.reason === 'auto' && latest === 'auto') ||
    (!!latest &&
      (input.deps.adapter.permissionModeRequiresAcquisition?.(input.sessionId, latest) ??
        latest !== input.binding.permissionMode))
  )
}

export async function tryReplaceContinuationChild(input: {
  deps: StructuredAgentSessionDeliveryLoopDeps
  sessionId: string
  session: ContinuationStopSession
  binding: NonNullable<ContinuationStopSession['child']>
  next: AgentJournalSubmission
  reason: StructuredAgentSessionAcquireReason
  toolsRefresh: () => Promise<LaunchToolsRefresh>
  accountDue: (signal?: AbortSignal) => Promise<boolean>
  signal?: AbortSignal
}): Promise<InputContinuationStep> {
  if (!(await continuationRequiresAcquire(input))) {
    return { kind: 'no-replacement' }
  }
  const stopped = await stopInputContinuationChild(
    input.deps,
    input.sessionId,
    input.session,
    input.binding,
    input.next,
    input.reason,
    input.signal
  )
  return stopped === 'vetoed'
    ? { kind: 'vetoed' }
    : { kind: 'claim', claim: await input.deps.startProviderChild(input.sessionId, input.next) }
}

/** Bounds retries when a guarded `tools` stop stands down while refresh remains due. */
export async function acquireInputContinuationClaim(input: {
  reason: StructuredAgentSessionAcquireReason
  toolsRefresh: () => Promise<LaunchToolsRefresh>
  attempt: () => Promise<InputContinuationStep>
  vetoes: { count: number }
  signal: AbortSignal | undefined
  retryDelayMs?: number
}): Promise<
  | { kind: 'ready' }
  | { kind: 'failed' }
  | { kind: 'claim'; claim: StructuredAgentSessionStartClaim }
> {
  for (;;) {
    // Outside the chat's lane, bounded: the kept child's replay acks on its own meanwhile.
    const held =
      input.reason === 'tools' ? await awaitToolsRefresh(input.toolsRefresh, input.signal) : null
    if (held === 'pending') {
      return { kind: 'failed' }
    }
    const step = await input.attempt()
    if (step.kind === 'no-replacement') {
      return { kind: 'ready' }
    }
    if (step.kind === 'claim') {
      return step
    }
    // Intentionally cumulative across the handover (reset only on rebind) to bound ready <-> due oscillation.
    input.vetoes.count += 1
    if (input.vetoes.count >= MAX_TOOLS_STOP_VETOES) {
      return { kind: 'failed' }
    }
    if ((await waitForPromiseWithSignal(input.toolsRefresh(), input.signal)) === 'not-due') {
      return { kind: 'ready' }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await waitForPromiseWithSignal(
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, input.retryDelayMs ?? TOOLS_STOP_VETO_RETRY_MS)
        }),
        input.signal
      )
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    }
  }
}

/** Stops `binding` for an input continuation; returns `'vetoed'` when a guarded `tools` stop stands down. */
export async function stopInputContinuationChild(
  deps: {
    sessions: ReadonlyMap<string, ContinuationStopSession>
    adapter: Pick<StructuredAgentSessionDeliveryLoopDeps['adapter'], 'holdsDispatch'>
    readWork: (
      sessionId: string
    ) => (operation: { kind: 'child-work' }) => Promise<JournalWorkAnswer<'child-work'> | null>
    childWorkOpen: StructuredAgentSessionDeliveryLoopDeps['childWorkOpen']
    readChildWork: StructuredAgentSessionDeliveryLoopDeps['readChildWork']
    stopPermissionTransitionChild?: StructuredAgentSessionDeliveryLoopDeps['stopPermissionTransitionChild']
    retireOutgrownChild: StructuredAgentSessionDeliveryLoopDeps['retireOutgrownChild']
  },
  sessionId: string,
  session: ContinuationStopSession,
  binding: NonNullable<ContinuationStopSession['child']>,
  next: AgentJournalSubmission,
  reason: StructuredAgentSessionAcquireReason,
  signal?: AbortSignal
): Promise<'stopped' | 'vetoed'> {
  const continuingId = next.clientMessageId
  let onlyIf: (() => boolean) | undefined
  if (reason === 'tools') {
    const unchanged = unchangedStructuredAgentSessionChild(session, binding)
    const work = await deps.readWork(sessionId)({ kind: 'child-work' })
    const owesNow = () =>
      structuredAgentSessionChildHasOpenWork(
        {
          childWorkOpen: () => deps.childWorkOpen(sessionId),
          providerHoldsDispatch: () =>
            deps.adapter.holdsDispatch?.(sessionId) === true ||
            [...(session.child?.heldSends?.() ?? [])].some((message) => message !== continuingId)
        },
        work
      ) ||
      structuredAgentSessionChildOwesWakeUp(
        work?.newestTurnCompletedAt,
        deps.readChildWork(sessionId)
      )
    if (!unchanged() || owesNow()) {
      return 'vetoed'
    }
    onlyIf = () => unchanged() && !owesNow()
  }
  await (deps.stopPermissionTransitionChild
    ? deps.stopPermissionTransitionChild(sessionId, `input-${reason}`, next, onlyIf)
    : deps.retireOutgrownChild(sessionId, continuingId, next))
  signal?.throwIfAborted()
  const owns = deps.sessions.get(sessionId) === session
  if (onlyIf && owns && session.child === binding && !binding.close) {
    return 'vetoed'
  }
  const ended = session.lastEndedChild
  if (
    !owns ||
    session.child ||
    !ended ||
    !sameProviderChild(ended, binding) ||
    !ended.rootGone ||
    ended.cause !== 'evict'
  ) {
    throw new Error('input continuation lost its provider binding')
  }
  return 'stopped'
}
