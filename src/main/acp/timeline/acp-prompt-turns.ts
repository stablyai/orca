import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  absorbAcpCompactionFrame,
  acpCompactionEnd,
  type AcpCompaction
} from '../turns/acp-compaction-turn'
import type { AcpDialect, AcpPromptCancel, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import { acpPromptFailureEnding } from '../turns/acp-prompt-failure'
import type { AcpTurnFailures } from './acp-turn-failures'
import { hookOutcomeRowBody } from '../../../shared/agent-session/journal/agent-session-hook-outcome'
import {
  AcpProvisionalFailureNotices,
  type PendingAcpFailureNotice
} from './acp-provisional-failure-notices'
import { acpStopReasonFailed } from '../turns/acp-turn-failure-evidence'
import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '../../../shared/native-chat/transcript/turns/native-chat-turn-status'

export type AcpPromptTurn = {
  clientMessageId: string
  turn: string
  requestedAt: number
  opened: boolean
  durationMs?: number
  // A command can quote a session-loss notice. Its text informs the row, never session recovery.
  compaction?: AcpCompaction & { notices: AcpProvisionalFailureNotices }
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
  /** A late RPC can supply a failure reason after the turn ends. */
  private last?: Pick<AcpPromptTurn, 'clientMessageId' | 'turn'>

  constructor(
    private readonly sessionId: string,
    private readonly dialect: AcpDialect,
    private readonly agentName?: string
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
        compaction: { reply: '', notices: new AcpProvisionalFailureNotices(this.dialect) }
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

  /** Hook refusal ends immediately; normal completion waits for the prompt reply. */
  awaitsReply(
    turn: string,
    end: Pick<AcpTurnEnding, 'stopReason' | 'durationMs' | 'hookBlock'>
  ): boolean {
    if (
      this.current?.turn !== turn ||
      !['end_turn', 'cancelled'].includes(end.stopReason) ||
      end.hookBlock
    ) {
      return false
    }
    this.current.durationMs = end.durationMs
    return true
  }

  compacting(turn: string | undefined): AcpPromptTurn | undefined {
    return turn !== undefined && this.current?.turn === turn && this.current.compaction
      ? this.current
      : undefined
  }

  /** True suppresses rendering the compaction's frame. */
  absorbCompaction(
    prompt: AcpPromptTurn | undefined,
    input: Parameters<AcpProvisionalFailureNotices['resolve']>[0]
  ): boolean {
    if (!prompt?.compaction) {
      return false
    }
    const { extension, update } = input
    const mapped = extension?.disposition === 'map' ? extension : undefined
    const { notices, completedId } = prompt.compaction
    if (update?.sessionUpdate === 'agent_message_chunk') {
      if (this.dialect.providerRetry?.(update)) {
        return true
      }
      if (mapped?.provisionalFailure) {
        const completion = completedId ?? null
        if (update.messageId) {
          // A replay from before recovery cannot turn a newer refusal into a quotation.
          const messages = (prompt.compaction.completionByMessage ??= new Map())
          const prior = messages.get(update.messageId)
          if (prior !== undefined && prior !== completion) {
            return true
          }
          messages.set(update.messageId, completion)
        }
        prompt.compaction.completionAtNotice = completion
      }
    }
    const { handled } = notices.resolve(
      { ...input, turn: prompt.turn },
      (entry) => {
        const appended = this.appendCompactionNoticeText(prompt, entry)
        notices.observeEmitted(prompt.turn, entry.standard.update, appended)
        return []
      },
      () => {
        this.settleCompactionNotices(prompt, true)
        return []
      }
    )
    if (handled) {
      return true
    }
    if (
      (update?.sessionUpdate === 'compaction_update' && update.status === 'failed') ||
      (mapped?.end && acpStopReasonFailed(mapped.end.stopReason))
    ) {
      this.settleCompactionNotices(prompt, true)
    }
    const consumed = absorbAcpCompactionFrame(prompt, mapped, update, this.dialect)
    if (prompt.compaction.completedId !== completedId) {
      notices.take(prompt.turn)
    }
    const leadingWhitespace =
      update?.sessionUpdate === 'agent_message_chunk' &&
      update.content.type === 'text' &&
      !prompt.compaction.reply
    if (update && !leadingWhitespace && !mapped?.failure && !mapped?.failureDetail) {
      notices.observeEmitted(prompt.turn, update, true)
    }
    return consumed
  }

  private appendCompactionNoticeText(
    prompt: AcpPromptTurn,
    entry: PendingAcpFailureNotice
  ): boolean {
    const { compaction } = prompt
    if (!compaction) {
      return false
    }
    // Skip a leading OMP diagnostic, but keep a continuation of the command reply.
    if (entry.extension.commitOnlyOnFailure && !compaction.reply) {
      return false
    }
    return absorbAcpCompactionFrame(prompt, undefined, entry.standard.update, this.dialect)
  }

  private settleCompactionNotices(prompt: AcpPromptTurn, failed: boolean): void {
    for (const entry of prompt.compaction?.notices.take(prompt.turn) ?? []) {
      const { extension, standard } = entry
      if (extension.commitOnlyOnFailure && !failed) {
        this.appendCompactionNoticeText(prompt, entry)
        continue
      }
      absorbAcpCompactionFrame(prompt, extension, standard.update, this.dialect)
    }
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
    this.settleCompactionNotices(prompt, acpStopReasonFailed(ending.stopReason))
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
    const prompt = this.current
    this.last = prompt?.compaction
      ? { clientMessageId: prompt.clientMessageId, turn: prompt.turn }
      : prompt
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
