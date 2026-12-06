import type { OrcaRuntimeService } from '../orca-runtime'
import type { RuntimeTerminalSummary } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  currentFencedDispatchRecipient,
  enqueueFencedDispatchMail,
  type LocalDispatchProcess
} from './db/messages/fenced-dispatch-mail'
import { createFencedMailboxAdapter, type FencedMailboxBackend } from './fenced-mailbox-adapter'
import { OrchestrationError } from './orchestration-error'

const targetPublishers = new WeakMap<
  OrcaRuntimeService,
  (terminal: RuntimeTerminalSummary) => string | undefined
>()

export function registerFencedMailboxTargets(
  runtime: OrcaRuntimeService,
  publish: (terminal: RuntimeTerminalSummary) => string | undefined
) {
  targetPublishers.set(runtime, publish)
  return () => targetPublishers.delete(runtime)
}

export function getFencedMailboxTargetPublisher(runtime: OrcaRuntimeService) {
  return targetPublishers.get(runtime)
}

export function createRuntimeFencedMailboxBackend(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'getOrchestrationDispatchAuthority'>
): FencedMailboxBackend {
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
    currentRecipient: (ids) => {
      const current = readLiveProcess(ids.handle)
      return current && currentFencedDispatchRecipient(runtime.getOrchestrationDb(), ids, current)
    },
    enqueue: (request) => {
      try {
        const result = enqueueFencedDispatchMail(runtime.getOrchestrationDb(), request, () =>
          readLiveProcess(request.recipient.handle)
        )
        return { state: 'queued', messageId: result.messageId }
      } catch (error) {
        if (error instanceof OrchestrationError && error.code === 'consumer_fenced') {
          return { state: 'target_changed' }
        }
        throw error
      }
    }
  }
}

export function createRuntimeFencedMailbox(
  runtime: Pick<
    OrcaRuntimeService,
    'getOrchestrationDb' | 'getExistingOrchestrationDb' | 'getOrchestrationDispatchAuthority'
  >,
  options: Omit<Parameters<typeof createFencedMailboxAdapter>[0], 'backend'>
) {
  const adapter = createFencedMailboxAdapter({
    ...options,
    backend: createRuntimeFencedMailboxBackend(runtime)
  })
  return {
    ...adapter,
    publishListedTerminal(terminal: RuntimeTerminalSummary) {
      if (!terminal.incarnationId || !terminal.ptyId || !terminal.connected || terminal.orphaned) {
        return undefined
      }
      const db = runtime.getExistingOrchestrationDb()
      const listed = runtime.getOrchestrationDispatchAuthority(terminal.handle)
      const expected = `${terminal.ptyId}:${terminal.incarnationId}`
      if (
        !db ||
        !listed?.paneKey ||
        listed.processIncarnation !== expected ||
        listed.ptyId !== terminal.ptyId ||
        listed.worktreeId !== terminal.worktreeId
      ) {
        return undefined
      }
      const dispatch = db.getActiveDispatchForIdentity(terminal.handle, listed.paneKey)
      const handle = dispatch?.assignee_handle
      const assignee = handle ? runtime.getOrchestrationDispatchAuthority(handle) : null
      if (
        !dispatch ||
        !handle ||
        !assignee ||
        assignee.ptyId !== terminal.ptyId ||
        assignee.processIncarnation !== expected ||
        assignee.paneKey !== listed.paneKey ||
        assignee.worktreeId !== terminal.worktreeId
      ) {
        return undefined
      }
      return adapter.publishTarget({ runId: dispatch.run_id, dispatchId: dispatch.id, handle })
    }
  }
}
