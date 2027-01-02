import { CODEX_STEER_REPLY_BOUNDARY_FRAME } from '#shared/agent-session/journal/agent-session-reply-boundary'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { isBotProseBlock } from '#shared/bot-quiet-result'
import { agentSessionReplyBoundaryBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { CodexTurnOrdinals } from './codex-turn-ordinals'
import { CodexOpenTextItems } from './codex-open-text-items'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { codexJournalItem } from '../items/codex-structured-item-translation'
import {
  codexItemIdentity,
  readCodexThreadItem,
  type CodexThreadItem,
  codexTurnItemKey
} from '../items/codex-thread-item-identity'
import { createCodexStructuredItemStreams } from '../items/codex-structured-item-streams'
import { readCodexItemStreamRecord } from '../items/codex-structured-item-stream-events'
import type { CodexHelperName } from '../items/codex-collab-agent-item-translation'
import {
  boundStreamItem,
  codexStructuredItemKey
} from '../items/codex-structured-item-stream-bounds'
import { codexCommandOutlivesTurn } from '../items/codex-command-lifecycle'
import {
  type CodexActiveJournalItem,
  type CodexItemTranslation,
  type CodexJournalItemNotification,
  type CodexJournalTranslationAdmission,
  type CodexJournalTranslatorDeps,
  CODEX_JOURNAL_ADMITTED
} from './codex-structured-journal-contracts'
import {
  MAX_CODEX_ACTIVE_ITEMS,
  MAX_CODEX_DETAIL_BYTES,
  MAX_CODEX_DETAIL_ENTRIES,
  MAX_CODEX_IDENTITY_ENTRIES
} from './codex-structured-journal-limits'
import {
  appendCodexLifecycleItem,
  appendCodexTranslatedItem,
  publishCodexLifecycle
} from './codex-structured-journal-sink'
import { readCodexJournalString } from './codex-structured-journal-translation-values'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readCodexDispatchEcho } from '../turns/codex-dispatch-receipt-correlation'
import {
  codexCompletedItem,
  interruptedCodexItemBody,
  withCodexItemLifecycle
} from '../items/codex-unfinished-item-body'
import {
  endedJournalReasoning,
  type JournalReasoningLifecycle
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-reasoning-row'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import { codexFileChangeApprovalDetail } from '../prompts/codex-file-change-approval-detail'

export class CodexJournalItems {
  readonly ordinals = new CodexTurnOrdinals()
  readonly activeItems = new Map<string, CodexActiveJournalItem>()
  readonly streams
  readonly openText: CodexOpenTextItems
  /** Each item's row: live by `codexStructuredItemKey`; imported or seeded by `codexTurnItemKey`. */
  readonly identities = new Map<string, AgentJournalItemIdentity>()
  private readonly details = new Map<string, string>()
  private completedReply: Extract<AgentJournalItemIdentity, { provider: 'codex' }> | undefined

  constructor(
    private readonly deps: Pick<
      CodexJournalTranslatorDeps,
      | 'sink'
      | 'coalesceMs'
      | 'maxRetainedBytes'
      | 'schedule'
      | 'now'
      | 'historyImport'
      | 'dispatchEchoes'
      | 'primaryThreadId'
      | 'mcpApps'
    > & { attributionFor: CodexRowAttribution },
    private readonly activeTurn: (threadId: string) => string | null,
    private readonly suppress: (threadId: string, turnId: string) => void,
    private readonly helperName?: CodexHelperName
  ) {
    this.streams = createCodexStructuredItemStreams({
      sink: deps.sink,
      coalesceMs: deps.coalesceMs,
      maxRetainedBytes: deps.maxRetainedBytes,
      schedule: deps.schedule,
      turnIdFor: (threadId, params) => readCodexTurnId(params) ?? this.activeTurn(threadId),
      identityFor: (threadId, turnId, item) => {
        const identity = this.identityFor(threadId, turnId, item)
        this.openText.note(threadId, turnId, item, identity, false)
        return identity
      },
      attributionFor: deps.attributionFor,
      onPersisted: (threadId, itemId) => this.openText.markPersisted(threadId, itemId)
    })
    this.openText = new CodexOpenTextItems(this, deps.sink, activeTurn, deps.historyImport)
  }

  detailFor(threadId: string, itemId: string): string | null {
    const key = codexStructuredItemKey(threadId, itemId)
    const item = this.activeItems.get(key)?.item
    return item?.type === 'fileChange'
      ? codexFileChangeApprovalDetail(item.changes)
      : (this.details.get(key) ?? null)
  }

  /** Ask before `handle`, which opens the item. Codex can reuse an item id in a later turn. */
  repeatsStart({ method, threadId, params }: CodexJournalItemNotification): boolean {
    const item = readCodexThreadItem(readCodexItemStreamRecord(params).item)
    const open = item && this.activeItems.get(codexStructuredItemKey(threadId, item.id))
    return (
      method === 'item/started' &&
      open?.turnId === (readCodexTurnId(params) ?? this.activeTurn(threadId))
    )
  }

  handle(
    event: CodexJournalItemNotification,
    source: 'live' | 'history' = 'live'
  ): CodexItemTranslation {
    const params = readCodexItemStreamRecord(event.params)
    const item = readCodexThreadItem(params.item)
    if (!item) {
      return { handled: false }
    }
    const turnId = readCodexTurnId(event.params) ?? this.activeTurn(event.threadId)
    // A running tool keeps the row it streams to (a seeded one's own, even once out of the cache).
    const tracked = this.activeItems.get(codexStructuredItemKey(event.threadId, item.id))?.identity
    if (typeof event.helperSnapshot === 'string' && tracked) {
      return { handled: true, admission: CODEX_JOURNAL_ADMITTED }
    }
    const identity =
      tracked?.provider === 'orca' ? tracked : this.identityFor(event.threadId, turnId, item)
    // Count echoes for stable resume ordinals, but user bubbles come from submissions.
    if (source === 'live' && item.type === 'userMessage') {
      return this.userMessageEcho(event, item, identity)
    }
    if (event.method === 'item/started' && ['contextCompaction', 'imageView'].includes(item.type)) {
      return { handled: true, admission: CODEX_JOURNAL_ADMITTED }
    }
    const itemKey = codexStructuredItemKey(event.threadId, item.id)
    const active = event.method === 'item/completed' ? this.activeItems.get(itemKey) : undefined
    const receivedAt = event.observedAt ?? this.deps.now?.() ?? Date.now()
    const lifecycle: JournalReasoningLifecycle =
      source === 'history'
        ? endedJournalReasoning()
        : event.method === 'item/completed'
          ? // Without words seen before the end, completion cannot establish a duration.
            endedJournalReasoning(
              item.type === 'reasoning' && this.showedWords(event.threadId, item.id, active)
                ? receivedAt
                : undefined
            )
          : { state: 'running' }
    const translated = withCodexItemLifecycle(
      codexCompletedItem(
        codexJournalItem(item, this.helperName, active?.item),
        item.type === 'agentMessage' || item.type === 'reasoning'
          ? this.openWords(event, turnId, item, identity)
          : active,
        this.streams
      ),
      lifecycle,
      source === 'live' && event.method === 'item/completed' ? receivedAt : undefined
    )
    const command = readCodexJournalString(item, 'command')
    if (command) {
      const boundedCommand = Buffer.from(command, 'utf8')
        .subarray(0, MAX_CODEX_DETAIL_BYTES)
        .toString('utf8')
      this.details.set(itemKey, boundedCommand)
    }
    if (!translated.body) {
      if (event.method === 'item/completed') {
        this.streams.forget(event.threadId, item.id)
        this.activeItems.delete(itemKey)
        this.openText.delete(event.threadId, item.id)
      } else {
        const admission = this.trimActiveState(this.growsActiveSet(itemKey, item))
        if (!admission.accepted) {
          return { handled: true, admission }
        }
        // Preserve the start time while the row waits for its first text.
        this.track(event.threadId, turnId, item, identity, receivedAt)
      }
      return { handled: true, admission: CODEX_JOURNAL_ADMITTED }
    }
    // Coalescing can delay the first write until completion; preserve the item's start time.
    const startedAt = event.method === 'item/completed' ? active?.startedAt : receivedAt
    const admission = appendCodexTranslatedItem(
      this.deps.sink,
      event,
      identity,
      translated.body,
      {
        ...this.deps.attributionFor(event.threadId, turnId),
        ...(startedAt === undefined ? {} : { observedAt: startedAt })
      },
      turnId,
      item,
      source === 'live' ? this.deps : undefined
    )
    if (!admission.accepted || typeof event.helperSnapshot === 'string') {
      return { handled: true, admission }
    }
    if (source === 'live') {
      this.noteReplyItem(event, turnId, item, identity, translated.body, active)
    }
    if (event.method === 'item/completed') {
      this.streams.forget(event.threadId, item.id)
      this.activeItems.delete(itemKey)
      this.openText.delete(event.threadId, item.id)
    } else {
      const trimAdmission = this.trimActiveState(this.growsActiveSet(itemKey, item))
      if (!trimAdmission.accepted) {
        return { handled: true, admission: trimAdmission }
      }
      this.track(event.threadId, turnId, item, identity, receivedAt, true)
    }
    return { handled: true, admission: CODEX_JOURNAL_ADMITTED }
  }

  /** The reply or thought this completion ends, also when Codex sent only its pieces and never its start. */
  private openWords(
    { method, threadId }: CodexJournalItemNotification,
    turnId: string | null,
    item: CodexThreadItem,
    identity: AgentJournalItemIdentity
  ): CodexActiveJournalItem | undefined {
    // Without its stream only the first words are at hand; the saved row can hold more.
    const written = this.streams.identity(threadId, item.id)
    if (
      method !== 'item/completed' ||
      !written ||
      agentJournalItemKey(written) !== agentJournalItemKey(identity)
    ) {
      return undefined
    }
    const active = this.activeItems.get(codexStructuredItemKey(threadId, item.id))
    return active ?? { threadId, turnId, identity, item }
  }

  dispose(): void {
    this.streams.dispose()
    this.openText.clear()
    this.identities.clear()
    this.completedReply = undefined
    this.details.clear()
    this.activeItems.clear()
  }

  /** A kept agent's running command: later output streams onto its row with its saved fields. */
  seedRunning(thread: string, turn: string, item: CodexThreadItem, id?: AgentJournalItemIdentity) {
    return this.track(thread, turn, item, id ?? this.identityFor(thread, turn, item))
  }

  /** Tracks a start again under a newly assigned identity. */
  retrack({ threadId, turnId, item, startedAt }: CodexActiveJournalItem): void {
    this.track(threadId, turnId, item, this.identityFor(threadId, turnId, item), startedAt)
  }

  private track(
    threadId: string,
    turnId: string | null,
    item: CodexThreadItem,
    identity: AgentJournalItemIdentity,
    startedAt?: number,
    persisted = false
  ): AgentJournalItemIdentity {
    const retainedItem = codexCommandOutlivesTurn(item)
      ? (boundStreamItem(item) as CodexThreadItem)
      : item
    this.streams.track(threadId, turnId, retainedItem, identity, startedAt)
    this.openText.note(threadId, turnId, retainedItem, identity, persisted)
    this.activeItems.set(codexStructuredItemKey(threadId, item.id), {
      threadId,
      turnId,
      identity,
      item: retainedItem,
      ...(startedAt === undefined || (item.type === 'reasoning' && !persisted)
        ? {}
        : { startedAt }),
      ...(this.helperName ? { helperName: this.helperName } : {})
    })
    return identity
  }

  private noteReplyItem(
    { method, threadId }: CodexJournalItemNotification,
    turnId: string | null,
    item: CodexThreadItem,
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    active?: CodexActiveJournalItem
  ): void {
    if (item.type !== 'agentMessage') {
      // New work resumes the turn. Completing an earlier tool only updates its existing row.
      const answer = this.completedReply
      if (!active && answer?.threadId === threadId && answer.turnId === turnId) {
        this.completedReply = undefined
      }
      return
    }
    if (
      method === 'item/completed' &&
      item.phase === 'final_answer' &&
      item.delivery !== 'async' &&
      identity.provider === 'codex' &&
      identity.threadId === this.deps.primaryThreadId?.() &&
      identity.turnId === this.activeTurn(identity.threadId) &&
      (this.completedReply?.turnId !== identity.turnId ||
        this.completedReply.ordinal < identity.ordinal) &&
      body.kind === 'message' &&
      body.blocks.some(isBotProseBlock)
    ) {
      this.completedReply = identity
    }
  }

  private userMessageEcho(
    event: CodexJournalItemNotification,
    item: CodexThreadItem,
    identity: AgentJournalItemIdentity
  ): CodexItemTranslation {
    const echo = readCodexDispatchEcho(item, identity, this.deps.dispatchEchoes, event)
    let admission: CodexJournalTranslationAdmission = CODEX_JOURNAL_ADMITTED
    const answer = this.completedReply
    if (
      echo &&
      answer &&
      identity.provider === 'codex' &&
      identity.ordinal === answer.ordinal + 1 &&
      identity.threadId === answer.threadId &&
      identity.turnId === answer.turnId &&
      this.activeTurn(answer.threadId) === answer.turnId &&
      this.deps.dispatchEchoes?.echoedVia(echo.clientMessageId, answer.threadId, answer.turnId) ===
        'steer'
    ) {
      // A message's submission can precede a tool call. Only its echo confirms when Codex resumed.
      admission = appendCodexLifecycleItem(
        this.deps.sink,
        {
          provider: 'orca',
          clientMessageId: `codex-reply-boundary:${agentJournalItemKey(answer)}`
        },
        { kind: 'status', ...agentSessionReplyBoundaryBody(CODEX_STEER_REPLY_BOUNDARY_FRAME) },
        this.deps.attributionFor(answer.threadId, answer.turnId)
      )
      // Only backpressure retries the echo. A closed sink must not hide an accepted send.
      if (!admission.accepted && admission.reason === 'backpressure') {
        return { handled: true, admission }
      }
      this.completedReply = undefined
    }
    return {
      handled: true,
      admission,
      ...(echo ? { dispatchEcho: echo } : {})
    }
  }

  private identityFor(
    threadId: string,
    turnId: string | null,
    item: Parameters<typeof codexItemIdentity>[0]['item']
  ): AgentJournalItemIdentity {
    const turnKey = codexTurnItemKey(threadId, turnId, item.id)
    const key = this.deps.historyImport ? turnKey : codexStructuredItemKey(threadId, item.id)
    // A row history import left running is seeded under its turn; its live end updates it.
    const existing = this.identities.get(turnKey) ?? this.identities.get(key)
    // Providers can reuse a message id in a later turn; that message is a new row.
    if (existing && !(turnId && existing.provider === 'codex' && existing.turnId !== turnId)) {
      return existing
    }
    const identity = codexItemIdentity({
      threadId,
      turnId,
      item,
      ordinals: this.ordinals,
      historyImport: this.deps.historyImport
    })
    this.identities.set(key, identity)
    while (this.identities.size > MAX_CODEX_IDENTITY_ENTRIES) {
      this.identities.delete(this.identities.keys().next().value ?? '')
    }
    while (this.details.size > MAX_CODEX_DETAIL_ENTRIES) {
      const oldest = this.details.keys().next().value
      if (typeof oldest === 'string') {
        this.details.delete(oldest)
      }
    }
    return identity
  }

  /** Its row was saved with words. The person writing mid-turn clears that note, not the item's words. */
  private showedWords(threadId: string, itemId: string, active?: CodexActiveJournalItem): boolean {
    return (
      this.openText.isPersisted(threadId, itemId) ||
      codexCompletedItem({ body: null, handled: true }, active, this.streams).body !== null
    )
  }

  private growsActiveSet(itemKey: string, item: CodexThreadItem): boolean {
    return !this.activeItems.has(itemKey) && !codexCommandOutlivesTurn(item)
  }

  /** Evict before tracking so stream bounds cannot discard text needed to settle the evictee. */
  private trimActiveState(incoming: boolean): CodexJournalTranslationAdmission {
    const room = MAX_CODEX_ACTIVE_ITEMS - (incoming ? 1 : 0)
    while (this.activeItems.size - this.streams.persistentCount > room) {
      const oldest = [...this.activeItems].find(
        ([, active]) => !codexCommandOutlivesTurn(active.item)
      )?.[0]
      if (typeof oldest !== 'string') {
        break
      }
      const evicted = this.activeItems.get(oldest)
      if (evicted) {
        const body = interruptedCodexItemBody(evicted, this.streams)
        if (body) {
          const admission = appendCodexLifecycleItem(this.deps.sink, evicted.identity, body, {
            ...this.deps.attributionFor(evicted.threadId, evicted.turnId),
            ...(evicted.startedAt === undefined ? {} : { observedAt: evicted.startedAt })
          })
          if (!admission.accepted) {
            return admission
          }
          const published = publishCodexLifecycle(this.deps.sink)
          if (!published.accepted) {
            return published
          }
        }
        this.streams.forget(evicted.threadId, evicted.item.id)
        this.openText.delete(evicted.threadId, evicted.item.id)
        this.suppress(evicted.threadId, evicted.turnId ?? 'outside-turn')
      }
      this.activeItems.delete(oldest)
    }
    return CODEX_JOURNAL_ADMITTED
  }
}
