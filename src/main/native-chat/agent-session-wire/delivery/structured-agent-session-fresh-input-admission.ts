import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  LaunchToolsRefresh,
  StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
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
  continuingId: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted || !deps.childOnOtherAccount) {
    return false
  }
  try {
    const other = await waitForPromiseWithSignal(deps.childOnOtherAccount(sessionId), signal)
    if (!other || signal?.aborted) {
      return false
    }
    const retained = deps.retainedWork
      ? await waitForPromiseWithSignal(deps.retainedWork(sessionId, continuingId), signal)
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
      if (retained !== true && (await deps.childOnOtherAccount?.(sessionId))) {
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

/** Stops `binding` for an input continuation; returns false when a guarded `tools` stop stands down. */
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
  continuingId: string,
  reason: StructuredAgentSessionAcquireReason,
  signal?: AbortSignal
): Promise<boolean> {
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
      return false
    }
    onlyIf = () => unchanged() && !owesNow()
  }
  await (deps.stopPermissionTransitionChild
    ? deps.stopPermissionTransitionChild(sessionId, `input-${reason}`, onlyIf)
    : deps.retireOutgrownChild(sessionId, continuingId))
  signal?.throwIfAborted()
  const owns = deps.sessions.get(sessionId) === session
  if (onlyIf && owns && session.child === binding && !binding.close) {
    return false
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
  return true
}
