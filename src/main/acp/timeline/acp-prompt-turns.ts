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
import type {
  AcpProvisionalFailureNotices,
  PendingAcpFailureNotice
} from './acp-provisional-failure-notices'
import { acpStopReasonFailed } from '../turns/acp-turn-failure-evidence'
import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '../../../shared/native-chat/transcript/turns/native-chat-turn-status'

export type AcpPromptTurn = {
  clientMessageId: string
  turn: string
  requestedAt: number
  opened: boolean
  durationMs?: number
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
    input: Parameters<AcpProvisionalFailureNotices['resolve']>[0],
    failures: AcpTurnFailures
  ): boolean {
    if (!prompt) {
      return false
    }
    const notices = failures.provisional
    const { handled } = notices.resolve(
      { ...input, turn: prompt.turn },
      (entry) => {
        notices.observeEmitted(prompt.turn, entry.standard.update, true)
        this.appendCompactionNoticeText(prompt, entry)
        return []
      },
      () => {
        this.settleCompactionNotices(prompt, failures, true)
        return []
      }
    )
    if (handled) {
      return true
    }
    const { extension, update } = input
    const report =
      update &&
      (update.sessionUpdate === 'compaction_update'
        ? update
        : this.dialect.compactionUpdate?.(update))
    const startedId = prompt.compaction?.startedId
    if (report?.status === 'failed') {
      if (startedId !== undefined && report.compactionId !== startedId) {
        return true
      }
      this.settleCompactionNotices(prompt, failures, true)
    } else if (report?.status === 'completed' && report.compactionId === startedId) {
      // The agent recovered from these provisional notices before the command ended.
      notices.take(prompt.turn)
    }
    const mapped = extension?.disposition === 'map' ? extension : undefined
    if (update) {
      notices.observeEmitted(prompt.turn, update, !mapped?.failure && !mapped?.failureDetail)
    }
    return absorbAcpCompactionFrame(
      prompt,
      mapped,
      report ? { ...report, sessionUpdate: 'compaction_update' } : update,
      this.dialect
    )
  }

  private appendCompactionNoticeText(prompt: AcpPromptTurn, entry: PendingAcpFailureNotice): void {
    // Skip a leading OMP diagnostic, but keep a continuation of the command reply.
    if (!entry.extension.commitOnlyOnFailure || prompt.compaction?.reply.trimStart()) {
      absorbAcpCompactionFrame(prompt, undefined, entry.standard.update, this.dialect)
    }
  }

  private settleCompactionNotices(
    prompt: AcpPromptTurn,
    failures: AcpTurnFailures,
    failed: boolean
  ): void {
    for (const entry of failures.provisional.take(prompt.turn)) {
      const { extension, standard, lossTaken } = entry
      if (extension.commitOnlyOnFailure && !failed) {
        this.appendCompactionNoticeText(prompt, entry)
        continue
      }
      if (failed && !lossTaken) {
        failures.notification(undefined, extension)
      }
      absorbAcpCompactionFrame(prompt, extension, standard.update, this.dialect)
    }
  }

  endCompaction(
    turn: string,
    ending: AcpTurnEnding,
    failures: AcpTurnFailures
  ): ProviderTimelineEvent[] | undefined {
    const prompt = this.compacting(turn)
    if (!prompt?.compaction) {
      return undefined
    }
    this.settleCompactionNotices(prompt, failures, acpStopReasonFailed(ending.stopReason))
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
