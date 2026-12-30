import { randomUUID } from 'node:crypto'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { AcpItemOwnership } from './acp-item-ownership'
import type { SessionNotification, SessionUpdate } from '../generated/acp-protocol.generated'
import type { ProviderTimelineTextChannel } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { providerTimelineKeyPart } from '../../native-chat/agent-session-timeline/provider-timeline-identity'

/** Unnumbered chunks without a messageId share one stream so a channel switch ends the open message. */
export const ACP_ANONYMOUS_TEXT_STREAM = 'message'

/** One provider message may contain both reasoning and visible text. */
export function acpNamedTextKey(messageId: string, channel: ProviderTimelineTextChannel): string {
  return `message:${JSON.stringify([messageId, channel])}`
}

const messageOwnerKey = (messageId: string): string =>
  `message:${providerTimelineKeyPart(messageId)}`

type MessagePosition = { ordinal: number; channel?: string }

export type AcpMessageOwner = { turn?: string; settled?: boolean }

export type AcpTextDrop = {
  reason: 'turn-settled' | 'stream-mismatch'
  itemId: string | undefined
  channel: ProviderTimelineTextChannel
  threadId: string | undefined
  turnId: string | undefined
  producerAgentId?: string
}

export class AcpTurnMessages {
  private readonly turns = new Map<string, MessagePosition>()
  private readonly planSnapshots = new Map<string, number>()
  /** Turns an earlier app began: its saved messages hold the first ordinals, so these never reuse them. */
  private readonly carried = new Map<string, string>()
  /** Rows of agent-started messages Orca cut off by inference: `cut` is final, so a later chunk
   *  needs the next one. Outlives the turn, which ownership forgets once another closes. */
  private readonly interrupted = new BoundedMap<string, 'cut' | 'streaming'>({ maxEntries: 256 })
  /** The numbered message the last keyed update ended, until taken. */
  private ended: string | undefined
  /** The relayed prompt running, whose untagged updates are numbered in it. */
  private prompt: string | undefined

  constructor(
    private readonly owners: AcpItemOwnership,
    private readonly structuredPlanTasks = false
  ) {}

  /** The turn ended, but the agent's own messages in it may still stream: all of an agent-started
   *  turn's, or those a prompt's turn (`continuedOnly`) took over from one. */
  interrupt(turn: string, continuedOnly = false): void {
    for (const key of this.owners.keys(turn)) {
      if (key.startsWith('message:') && (!continuedOnly || this.interrupted.has(key))) {
        this.interrupted.set(key, 'cut')
      }
    }
  }

  /** The notification, its chunk renamed when it goes on with a message an inferred end cut off. */
  continued(notification: SessionNotification): SessionNotification {
    const { update } = notification
    if (
      this.interrupted.size === 0 ||
      (update.sessionUpdate !== 'agent_message_chunk' &&
        update.sessionUpdate !== 'agent_thought_chunk') ||
      !update.messageId
    ) {
      return notification
    }
    let messageId = update.messageId
    let key = messageOwnerKey(messageId)
    for (let part = 2; this.interrupted.get(key) === 'cut'; part += 1) {
      messageId = `${update.messageId}#${part}`
      key = messageOwnerKey(messageId)
    }
    if (messageId === update.messageId) {
      return notification
    }
    this.interrupted.set(key, 'streaming')
    return { ...notification, update: { ...update, messageId } }
  }

  /** Keep trailing chunks on the provider message's original turn. */
  owner(
    turn: string | undefined,
    update: SessionUpdate,
    settled: (turn: string) => boolean
  ): AcpMessageOwner {
    if (
      (update.sessionUpdate !== 'agent_message_chunk' &&
        update.sessionUpdate !== 'agent_thought_chunk') ||
      !update.messageId
    ) {
      return { turn }
    }
    const owner = this.owners.get(messageOwnerKey(update.messageId))
    if (owner) {
      return { ...owner, settled: owner.settled || settled(owner.turn) }
    }
    return { turn, settled: turn !== undefined && settled(turn) }
  }

  /** The update, unless it trails a message whose turn already ended (`continued`, or by `owner`'s
   *  known-owner branch): a chunk with no known owner reads as new output. */
  newOutput(
    reported: SessionNotification | undefined,
    standard: SessionNotification | undefined
  ): SessionUpdate | undefined {
    const update = standard?.update
    if (
      (update?.sessionUpdate !== 'agent_message_chunk' &&
        update?.sessionUpdate !== 'agent_thought_chunk') ||
      !update.messageId
    ) {
      return update
    }
    const owner = this.owners.get(messageOwnerKey(update.messageId))
    const trails =
      standard !== reported ||
      (owner !== undefined && (owner.settled === true || this.owners.settled(owner.turn)))
    return trails ? undefined : update
  }

  observe(turn: string | undefined, update: SessionUpdate | undefined): void {
    if (
      turn !== undefined &&
      (update?.sessionUpdate === 'agent_message_chunk' ||
        update?.sessionUpdate === 'agent_thought_chunk') &&
      update.messageId
    ) {
      this.owners.remember(messageOwnerKey(update.messageId), turn)
    }
  }

  rejection(
    update: SessionUpdate | undefined,
    owner: AcpMessageOwner,
    threadId: string,
    turnId: string | undefined
  ): AcpTextDrop | undefined {
    if (
      !owner.settled ||
      (update?.sessionUpdate !== 'agent_message_chunk' &&
        update?.sessionUpdate !== 'agent_thought_chunk') ||
      !update.messageId
    ) {
      return undefined
    }
    const channel = update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'assistant'
    return {
      reason: 'turn-settled',
      itemId: acpNamedTextKey(update.messageId, channel),
      channel,
      threadId,
      turnId
    }
  }

  /** `turn` undefined: an update its agent left untagged, numbered in `running`, the prompt still
   *  running, when it is the relayed one `opened` recorded (an adopted one resolves every update to
   *  it, so live and replayed numbering agree). */
  key(turn: string | undefined, update: SessionUpdate, running?: string): string | undefined {
    if (
      (update.sessionUpdate === 'agent_message_chunk' ||
        update.sessionUpdate === 'agent_thought_chunk') &&
      update.messageId
    ) {
      return acpNamedTextKey(
        update.messageId,
        update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'assistant'
      )
    }
    const scope = turn ?? (running !== undefined && running === this.prompt ? running : undefined)
    if (scope === undefined || (turn !== undefined && !this.owners.isLive(turn))) {
      return undefined
    }
    const state = this.turns.get(scope) ?? { ordinal: 0 }
    this.turns.set(scope, state)
    const chunk =
      update.sessionUpdate === 'agent_message_chunk' ||
      update.sessionUpdate === 'agent_thought_chunk'
    const resets =
      chunk ||
      update.sessionUpdate === 'user_message_chunk' ||
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'plan' ||
      (this.structuredPlanTasks &&
        (update.sessionUpdate === 'plan_update' || update.sessionUpdate === 'plan_removed'))
    if (resets && state.channel !== undefined && state.channel !== update.sessionUpdate) {
      this.ended = this.position(scope, state.ordinal)
      state.channel = undefined
    }
    if (!chunk) {
      return undefined
    }
    if (state.channel !== update.sessionUpdate) {
      state.ordinal += 1
      state.channel = update.sessionUpdate
    }
    return this.position(scope, state.ordinal)
  }

  /** The numbered message the last keyed update ended: its stream can close now. */
  takeEnded(): string | undefined {
    const ended = this.ended
    this.ended = undefined
    return ended
  }

  /** Close an open numbered assistant stream at an in-turn reply boundary so the next reply starts a new row. */
  closeOpen(turn: string | undefined, running?: string): string | undefined {
    const scope = turn ?? (running !== undefined && running === this.prompt ? running : undefined)
    if (scope === undefined) {
      return undefined
    }
    const state = this.turns.get(scope)
    if (!state || state.channel !== 'agent_message_chunk') {
      return undefined
    }
    state.channel = undefined
    return this.position(scope, state.ordinal)
  }

  /** Deterministic replay-safe key for an in-turn reply boundary marker. */
  boundaryKey(turn: string, ordinal: number): string {
    const carried = this.carried.get(turn)
    return `reply-boundary:${JSON.stringify(carried ? [turn, ordinal, carried] : [turn, ordinal])}`
  }

  /** Deterministic replay-safe key for a turn's nth row of pictures. */
  pictureKey(turn: string, row: number): string {
    const carried = this.carried.get(turn)
    return `message-pictures:${JSON.stringify(carried ? [turn, row, carried] : [turn, row])}`
  }

  /** Deterministic replay-safe key per structured ACP plan snapshot so later updates bypass settled-tool guards. */
  planSnapshotKey(turn: string | undefined, running?: string): string {
    const scope = turn ?? (running !== undefined && running === this.prompt ? running : 'thread')
    const ordinal = (this.planSnapshots.get(scope) ?? 0) + 1
    this.planSnapshots.set(scope, ordinal)
    const carried = turn === undefined ? undefined : this.carried.get(turn)
    return `acp-plan-snapshot:${JSON.stringify(carried ? [scope, ordinal, carried] : [scope, ordinal])}`
  }

  private position(turn: string, ordinal: number): string {
    const carried = this.carried.get(turn)
    return `turn-message:${JSON.stringify(carried ? [turn, ordinal, carried] : [turn, ordinal])}`
  }

  /** A prompt opened. `numbered`: a relayed chat's, whose replay starts at its first line, so its
   *  untagged updates are numbered in it too. `salt`: a replay renumbering it (see `carry`). */
  opened(turn: string, numbered: boolean, salt?: string): void {
    this.prompt = numbered ? turn : undefined
    if (salt) {
      this.carry(turn, salt)
    }
  }

  /** `salt`: the same for every replay from one start, so a restart that replays it again rewrites
   *  the rows the last one wrote; a replay from elsewhere numbers rows of its own. */
  carry(turn: string, salt: string = randomUUID()): void {
    this.carried.set(turn, `carried:${salt}`)
  }

  dispose(): void {
    this.turns.clear()
    this.planSnapshots.clear()
    this.carried.clear()
    this.interrupted.clear()
    this.prompt = undefined
  }

  end(turn: string): void {
    this.turns.delete(turn)
    this.planSnapshots.delete(turn)
    this.carried.delete(turn)
    if (this.prompt === turn) {
      this.prompt = undefined
    }
  }
}
