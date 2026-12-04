import type { OrcaRuntimeService } from '../orca-runtime'
import {
  currentFencedDispatchRecipient,
  enqueueFencedDispatchMail,
  type FencedDispatchRecipient,
  type LocalDispatchProcess
} from './db/messages/fenced-dispatch-mail'
import { OrchestrationError } from './orchestration-error'

export function createRuntimeFencedMailboxBackend(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'getOrchestrationDispatchAuthority'>
) {
  function readLiveProcess(handle: string): LocalDispatchProcess | undefined {
    const authority = runtime.getOrchestrationDispatchAuthority(handle)
    if (
      !authority?.ptyId ||
      authority.terminalHandle !== handle ||
      authority.hostScope.kind !== 'local' ||
      authority.hostScope.hostId !== 'local' ||
      !authority.paneKey ||
      !authority.processIncarnation ||
      !authority.launchTokenHash
    ) {
      return undefined
    }
    return {
      handle,
      paneKey: authority.paneKey,
      processIncarnation: authority.processIncarnation,
      launchTokenHash: authority.launchTokenHash
    }
  }

  return {
    currentRecipient: (ids: { runId: string; dispatchId: string; handle: string }) => {
      const current = readLiveProcess(ids.handle)
      return current && currentFencedDispatchRecipient(runtime.getOrchestrationDb(), ids, current)
    },
    enqueue: (request: {
      operationId: string
      actor: { issuer: string; subject: string; label: string }
      recipient: FencedDispatchRecipient
      body: string
    }) => {
      try {
        const result = enqueueFencedDispatchMail(runtime.getOrchestrationDb(), request, () =>
          readLiveProcess(request.recipient.handle)
        )
        return { state: 'queued' as const, messageId: result.messageId }
      } catch (error) {
        if (error instanceof OrchestrationError && error.code === 'consumer_fenced') {
          return { state: 'target_changed' as const }
        }
        throw error
      }
    }
  }
}
