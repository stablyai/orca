import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { forkAdvertised } from './acp-fork-advertised'
import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import type { StructuredAgentSessionConversationCopyInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'
import { randomUUID } from 'node:crypto'
import { ProviderAcquisitionStarts } from '../../provider-process/provider-acquisition-starts'
import { ACP_CONVERSATION_COPY_TIMEOUT_MS, copyAcpConversation } from './acp-conversation-copy'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

/** Copy children never gate the original chat's start. */
export class AcpConversationCopies {
  private readonly children = new ProviderAcquisitionStarts<AcpStructuredConnection>()
  private readonly shutdown = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()

  constructor(private readonly deps: AcpStructuredSessionAdapterDeps) {}

  copy = async (input: StructuredAgentSessionConversationCopyInput, live?: AcpStructuredChild) => {
    input.signal?.throwIfAborted()
    this.shutdown.signal.throwIfAborted()
    const attached =
      live &&
      isAcpReadySession(live) &&
      live.journalClosed === null &&
      live.connection.forkWithMapping &&
      live.lane.translator.providerSessionId === input.providerSessionId
        ? live
        : null
    const signal = input.signal
      ? AbortSignal.any([input.signal, this.shutdown.signal])
      : this.shutdown.signal
    const gate = attached ? undefined : this.deps.spec.launchGate?.enter(signal)
    const attachedDeadline = attached
      ? AbortSignal.any([signal, AbortSignal.timeout(ACP_CONVERSATION_COPY_TIMEOUT_MS)])
      : undefined
    const copy = attached
      ? forkAdvertised(attached.connection, input, attached.cwd, this.deps.spec, attachedDeadline)
      : copyAcpConversation(this.deps, input, {
          signal: gate?.signal ?? signal,
          track: (connection) => {
            this.children.retainFailed(randomUUID(), connection)
            this.deps.spec.launchGate?.retain(connection)
          }
        })
    const tracked = copy.finally(() => {
      this.pending.delete(tracked)
      gate?.leave()
    })
    this.pending.add(tracked)
    return waitForPromiseWithSignal(tracked, attachedDeadline)
  }

  async closeAll(): Promise<boolean> {
    this.shutdown.abort()
    await Promise.allSettled(this.pending)
    const closed = await Promise.all(
      this.children.failedSessionIds().map((id) => this.children.stopFailed(id))
    )
    return closed.every(Boolean)
  }
}
