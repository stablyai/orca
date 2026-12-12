import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionCommandRun
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { randomUUID } from 'node:crypto'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import {
  agentSessionCompactionRow,
  compactionIdentifier
} from '../../../shared/agent-session/conversation-context/agent-session-compaction'
import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { JsonlRpcResponseError } from '../../jsonl-rpc/peer-reply'
import type { PiRpcContextUsage } from './rpc-context-usage'
import type { PiRpcSession } from './rpc-session'

/** Pi compacting its context: what the chat shows, and the wait a send needs meanwhile. */
export class PiRpcCompaction {
  private current?: PromiseWithResolvers<void>
  /** A /compact Orca sent is running: its failure is the request's rejection, not this end event. */
  requested = false
  constructor(
    private readonly context: PiRpcContextUsage,
    private readonly hooks?: { onCompactionStart?: () => void; onCompactionEnd?: () => void }
  ) {}

  get running(): boolean {
    return this.current !== undefined
  }

  start(): ProviderTimelineEvent[] {
    this.hooks?.onCompactionStart?.()
    this.current ??= Promise.withResolvers()
    return [
      ...this.context.compacting(),
      { type: 'activity', text: NATIVE_CHAT_COMPACTING_ACTIVITY }
    ]
  }

  /** Pi's end event: its result on success, an error message on failure, `aborted` when stopped. */
  end(frame: Record<string, unknown>): ProviderTimelineEvent[] {
    this.hooks?.onCompactionEnd?.()
    this.release()
    this.context.compacted(frame.result)
    const requested = this.requested
    this.requested = false
    return [{ type: 'activity', text: null }, ...piCompactionRow(frame, requested)]
  }

  /** Pi refuses prompts during a requested compaction; like Pi's own TUI, sends wait for any. */
  async waitForEnd(signal?: AbortSignal): Promise<void> {
    while (this.current) {
      await waitForPromiseWithSignal(this.current.promise, signal)
    }
  }

  /** Lets waiting sends go when the session ends mid-compaction. */
  release(): void {
    this.current?.resolve()
    this.current = undefined
  }
}

function piCompactionRow(
  frame: Record<string, unknown>,
  requested: boolean
): ProviderTimelineEvent[] {
  const result = asRecord(frame.result)
  const item = `compaction:${randomUUID()}`
  if (result) {
    const { tokensBefore, estimatedTokensAfter } = result
    return [
      {
        type: 'item.close',
        item,
        body: agentSessionCompactionRow(tokensBefore, estimatedTokensAfter, result.summary, {
          provider: 'Pi',
          trigger: requested ? 'manual' : 'auto',
          measurement: 'estimated',
          firstKeptId: compactionIdentifier(result.firstKeptEntryId)
        })
      }
    ]
  }
  if (requested || frame.aborted === true || typeof frame.errorMessage !== 'string') {
    return []
  }
  const failure = agentSessionFailureFact('compactionFailed', {
    detail: providerDiagnostic(frame.errorMessage, 'person')
  })
  return [
    {
      type: 'item.close',
      item,
      body: {
        kind: 'status',
        ...agentSessionFailureWords(failure, { agentName: 'Pi', surface: 'row' }),
        tone: 'error'
      }
    }
  ]
}

export async function compactPiRpcSession(
  session: PiRpcSession,
  command: StructuredAgentSessionCommandRun
): Promise<AgentSessionCommandAdmission> {
  await session.backgroundCompaction.beforeTurnOrCompact()
  session.turns.beginCommand(command)
  session.turns.compaction.requested = true
  try {
    await session.connection.request(
      'compact',
      command.instructions ? { customInstructions: command.instructions } : {},
      { timeoutMs: null }
    )
    session.turns.commandCompleted()
    return { state: 'accepted', providerIdentity: null }
  } catch (error) {
    if (!(error instanceof JsonlRpcResponseError)) {
      throw error
    }
    if (error.message === 'Nothing to compact (session too small)') {
      session.lane.apply([
        {
          type: 'item.close',
          item: `compact-noop:${command.turnId}`,
          body: { kind: 'status', tone: 'warning', text: error.message }
        }
      ])
      session.turns.commandCompleted()
      return { state: 'accepted', providerIdentity: null }
    }
    session.turns.commandRejected()
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(error.message, 'person')
        }),
        { agentName: 'Pi', surface: 'rejection' }
      )
    }
  } finally {
    session.turns.compaction.requested = false
  }
}
