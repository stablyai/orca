import {
  MAX_INPUT_PREPARATION_PASSES,
  refuseLiveInput,
  refuseUnstableInput
} from '../providers/structured-agent-session-dispatch-input'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  structuredAgentSessionPermissionRequiresAcquisition,
  type LaunchToolsRefresh,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import {
  commitInputDecision,
  type StructuredAgentSessionAdmitHostInput,
  type StructuredAgentSessionInputAdmission
} from './structured-agent-session-input-admission'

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
  deps: Pick<
    StructuredAgentSessionDeliveryLoopDeps,
    'serialize' | 'immediatePermission' | 'retainedWork' | 'childOnOtherAccount'
  > & {
    adapter: Pick<
      StructuredAgentSessionAdapter,
      'permissionModeRequiresAcquisition' | 'runningPermissionMode' | 'effectivePermissionMode'
    >
  },
  sessionId: string,
  next: AgentJournalSubmission,
  getBinding: () => Pick<StructuredAgentSessionProviderChild, 'fence' | 'permissionMode'>,
  validate: (signal?: AbortSignal) => Promise<void>,
  toolsRefresh: () => Promise<LaunchToolsRefresh>
): StructuredAgentSessionAdmitHostInput {
  return async (enqueue, signal, owner, kind = 'fresh') => {
    let admission: StructuredAgentSessionInputAdmission | undefined
    const invoked = deps.serialize(sessionId, async () => {
      await validate(signal)
      const body = kind === 'fresh' ? await owner.prepare(getBinding().fence) : undefined
      const permission = () => deps.immediatePermission?.(sessionId)
      const needsChild = (mode: ReturnType<typeof permission>) =>
        mode &&
        structuredAgentSessionPermissionRequiresAcquisition(
          deps.adapter,
          sessionId,
          getBinding().permissionMode,
          mode
        )
      let mode = permission()
      if (needsChild(mode)) {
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
      signal?.throwIfAborted()
      if (!owner.isCurrent()) {
        refuseLiveInput()
      }
      for (let pass = 0; pass < MAX_INPUT_PREPARATION_PASSES; pass++) {
        const decision = enqueue(mode ?? 'own', retained === true, body)
        if (decision.kind !== 'write') {
          return decision
        }
        if (pass === 0) {
          await owner.claim(getBinding().fence)
          signal?.throwIfAborted()
          if (!owner.isCurrent()) {
            refuseLiveInput()
          }
        }
        // Team policy can change outside the chat's ordering while the claim is saved.
        const current = permission()
        if (current === mode) {
          admission = commitInputDecision(decision)
          return admission
        }
        mode = current
        const effectiveMode = mode
          ? (deps.adapter.effectivePermissionMode?.(sessionId, mode) ?? mode)
          : mode
        if (kind === 'steer' && deps.adapter.runningPermissionMode?.(sessionId) !== effectiveMode) {
          refuseUnstableInput()
        }
        if (needsChild(mode)) {
          return { kind: 'acquire' as const, reason: 'permission' as const }
        }
      }
      refuseUnstableInput()
    })
    try {
      return await waitForPromiseWithSignal(invoked, signal)
    } catch (error) {
      // Enqueue is synchronous; Promise delivery must not turn an actual write into a withdrawal.
      if (admission?.kind === 'sent') {
        return admission
      }
      throw error
    }
  }
}
