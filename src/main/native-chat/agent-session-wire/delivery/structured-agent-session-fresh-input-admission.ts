import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  LaunchToolsRefresh,
  StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type {
  StructuredAgentSessionAdmitHostInput,
  StructuredAgentSessionInputAdmission
} from './structured-agent-session-input-admission'

export function createFreshInputAdmission(
  deps: StructuredAgentSessionDeliveryLoopDeps,
  sessionId: string,
  next: AgentJournalSubmission,
  getBinding: () => StructuredAgentSessionProviderChild,
  validate: (signal?: AbortSignal) => Promise<void>,
  toolsRefresh: () => Promise<LaunchToolsRefresh>,
  accountChanged: () => boolean,
  checkLaunchAccount: () => boolean | Promise<boolean> | undefined
): StructuredAgentSessionAdmitHostInput {
  return async (enqueue, signal, prepare, kind = 'fresh') => {
    let admission: StructuredAgentSessionInputAdmission | undefined
    const invoked = deps.serialize(sessionId, async () => {
      await validate(signal)
      const body = kind === 'fresh' ? await prepare(getBinding().fence) : undefined
      await validate(signal)
      if (kind === 'fresh') {
        const mismatch = checkLaunchAccount()
        if (mismatch && (await mismatch)) {
          return { kind: 'acquire' as const, reason: 'account' as const }
        }
      }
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
      await validate(signal)
      if (kind === 'fresh' && accountChanged()) {
        return { kind: 'acquire' as const, reason: 'account' as const }
      }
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
