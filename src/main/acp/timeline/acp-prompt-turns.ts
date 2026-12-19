import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  absorbAcpCompactionFrame,
  acpCompactionEnd,
  type AcpCompaction,
  type AcpCompactionFrame
} from '../turns/acp-compaction-turn'
import type { AcpDialect, AcpPromptCancel, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import { acpPromptFailureEnding } from '../turns/acp-prompt-failure'
import { acpStopReasonFailed } from '../turns/acp-turn-failure-evidence'
import type { AcpFailedPromptHold, AcpTurnFailures } from './acp-turn-failures'
import { hookOutcomeRowBody } from '../../../shared/agent-session/journal/agent-session-hook-outcome'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '../../../shared/native-chat/transcript/turns/native-chat-turn-status'

export type AcpPromptTurn = {
  clientMessageId: string
  turn: string
  requestedAt: number
  opened: boolean
  durationMs?: number
  heldFailure?: string
  stopped?: true
  compaction?: AcpCompaction
}

/**
 * `compactionTurn`: the host's `/compact` turn, already begun. `adopted`: an earlier app's prompt a
 * kept agent still runs, its turn saved already. `renumber`: the replay lacks that turn's first
 * lines, so its unnumbered messages take rows of their own, keyed by this.
 */
export type AcpPromptOpening = [compactionTurn?: string, adopted?: boolean, renumber?: string]

export const ACP_PROMPT_TURN_PREFIX = 'prompt:'
export const acpPromptTurnId = (clientMessageId: string): string =>
  `${ACP_PROMPT_TURN_PREFIX}${clientMessageId}`

export class AcpPromptTurns {
  current?: AcpPromptTurn
  /** Retain the ended prompt so its reply can supply a late failure reason. */
  last?: AcpPromptTurn

  constructor(
    private readonly sessionId: string,
    private readonly dialect: AcpDialect,
    private readonly agentName?: string,
    private readonly holdFailure?: AcpFailedPromptHold
  ) {}

  failure(
    clientMessageId: string,
    error: Error,
    at: number,
    failures: AcpTurnFailures
  ): AcpTurnEnding | ProviderTimelineEvent[] {
    const ending = acpPromptFailureEnding(this.dialect, error, at)
    if (this.current?.clientMessageId !== clientMessageId) {
      // A late answer may supply a failure reason missing from the provider's end.
      return this.last?.clientMessageId === clientMessageId && failures.has(this.last.turn)
        ? failures.row(this.last.turn, ending)
        : []
    }
    return ending
  }

  /** `compactionTurn`: reuse the host's already-open command turn for compaction. `adopted`: an
   *  earlier app's prompt a kept agent still runs; the chat shows its turn already. */
  open(
    clientMessageId: string,
    at: number,
    compactionTurn?: string,
    adopted = false
  ): { promptId: string; events: ProviderTimelineEvent[] } {
    if (this.current) {
      throw new Error('ACP prompt overlaps a prompt or load')
    }
    if (compactionTurn !== undefined) {
      this.current = {
        clientMessageId,
        turn: compactionTurn,
        requestedAt: at,
        opened: true,
        compaction: { reply: '' }
      }
      return {
        promptId: compactionTurn,
        events: [{ type: 'activity', text: NATIVE_CHAT_COMPACTING_ACTIVITY }]
      }
    }
    const turn = acpPromptTurnId(clientMessageId)
    this.current = { clientMessageId, turn, requestedAt: at, opened: adopted }
    const injected = this.dialect.injectedPromptIdentity === true
    return { promptId: turn, events: injected || adopted ? [] : this.start(turn, at) }
  }

  /** Start the active prompt turn if `turn` is it, otherwise open a provider/agent turn. */
  startOrOpen(turn: string, at: number): ProviderTimelineEvent[] {
    return turn === this.current?.turn ? this.start(turn, at) : [{ type: 'turn.open', turn, at }]
  }

  /** Keep Stop on its prompt even if teardown discards the flight before the reply arrives. */
  noteStop(): void {
    if (this.current) {
      this.current.stopped = true
    }
  }

  /** A matching prompt can still refine its failure before the coordinator sees an outcome. */
  beforeReply(
    turn: string,
    end: Omit<AcpTurnEnding, 'at' | 'notSignedIn'>,
    failures: AcpTurnFailures,
    finish: (ending: AcpTurnEnding) => ProviderTimelineEvent[]
  ): ProviderTimelineEvent[] | undefined {
    if (this.current?.turn !== turn || end.hookBlock) {
      return undefined
    }
    if (
      acpStopReasonFailed(end.stopReason) &&
      this.holdFailure?.(turn, (at) => {
        if (this.current?.turn !== turn) {
          return []
        }
        failures.sealQuota(turn)
        return finish(this.replyEnding({ ...end, at }))
      })
    ) {
      this.current.durationMs = end.durationMs
      this.current.heldFailure = end.stopReason
      return failures.row(turn, end)
    }
    if (!['end_turn', 'cancelled'].includes(end.stopReason)) {
      return undefined
    }
    this.current.durationMs = end.durationMs
    return []
  }

  /** A provider cancellation cannot undo the reported failure. A host Stop, close or steer can. */
  replyEnding(ending: AcpTurnEnding): AcpTurnEnding {
    const held = this.current?.heldFailure
    if (held && this.current?.stopped && !ending.hookBlock) {
      return {
        stopReason: 'cancelled',
        cancel: 'stop',
        at: ending.at,
        durationMs: this.current.durationMs
      }
    }
    const stopReason =
      held && ending.stopReason === 'cancelled' && !ending.cancel && !ending.hookBlock
        ? held
        : ending.stopReason
    return { ...ending, stopReason, durationMs: this.current?.durationMs }
  }

  compacting(turn: string | undefined): AcpPromptTurn | undefined {
    return turn !== undefined && this.current?.turn === turn && this.current.compaction
      ? this.current
      : undefined
  }

  /** True suppresses rendering the compaction's frame. */
  absorbCompaction(
    turn: string | undefined,
    extension: AcpCompactionFrame | undefined,
    update: SessionUpdate | undefined
  ): boolean {
    const prompt = this.compacting(turn)
    return prompt !== undefined && absorbAcpCompactionFrame(prompt, extension, update, this.dialect)
  }

  endCompaction(
    turn: string,
    ending: AcpTurnEnding,
    failures: Pick<AcpTurnFailures, 'write'>
  ): ProviderTimelineEvent[] | undefined {
    const prompt = this.compacting(turn)
    if (!prompt?.compaction) {
      return undefined
    }
    return acpCompactionEnd({
      ...prompt,
      ...ending,
      failures,
      compaction: prompt.compaction,
      thread: this.sessionId,
      dialect: this.dialect,
      agentName: this.agentName
    })
  }

  finish(): void {
    this.last = this.current
    this.current = undefined
  }

  /** Only discard refusals received before the turn opens. */
  refuse(clientMessageId: string): boolean {
    if (this.current?.clientMessageId !== clientMessageId || this.current.opened) {
      return false
    }
    this.current = undefined
    return true
  }

  start(turn: string, at: number): ProviderTimelineEvent[] {
    const prompt = this.current
    if (prompt?.turn !== turn || prompt.opened) {
      return []
    }
    prompt.opened = true
    return [
      { type: 'turn.open', turn, at },
      {
        type: 'input.accepted',
        clientMessageId: prompt.clientMessageId,
        requestedAt: prompt.requestedAt,
        join: { thread: this.sessionId, turn }
      }
    ]
  }
}

/** Hook denial completes the turn; a stable row key deduplicates repeated endings. */
export function acpTurnEndEvents(
  thread: string,
  turn: string,
  { stopReason, at, durationMs, hookBlock, cancel }: AcpTurnEnding
): ProviderTimelineEvent[] {
  const end = acpTurnEnd(turn, hookBlock ? 'end_turn' : stopReason, at, durationMs, cancel)
  const body = hookBlock && hookOutcomeRowBody('blocked', [hookBlock.reason ?? ''])
  return body
    ? [{ type: 'item.update', item: `hook-block:${turn}`, body, join: { thread, turn } }, end]
    : [end]
}

export function acpTurnEnd(
  turn: string,
  stopReason: string,
  at: number,
  durationMs?: number,
  cancel?: AcpPromptCancel
): ProviderTimelineEvent {
  return {
    type: 'turn.end',
    turn,
    at,
    state: stopReason === 'cancelled' ? 'interrupted' : 'completed',
    ...(stopReason === 'end_turn'
      ? { outcome: 'success' as const }
      : stopReason === 'cancelled'
        ? cancel === 'close'
          ? {}
          : {
              outcome: 'cancellation' as const,
              // Cut short only to take a newer message: the next turn answers, so no stop to report.
              ...(cancel === 'steer' ? { steered: true as const } : {})
            }
        : ['refusal', 'max_tokens', 'max_turn_requests', 'error', 'rate_limit'].includes(stopReason)
          ? { outcome: 'failure' as const }
          : {}),
    ...(durationMs === undefined ? {} : { durationMs })
  }
}
