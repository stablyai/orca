// `!compact` from a chat app: the chat's own `/compact`. It is no message of the conversation: only
// an entry on the link says where Orca posts how it ended, also after a restart.
import { randomUUID } from 'node:crypto'
import { agentSessionCompactCommandText } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { isAgentSessionCompactionRow } from '#shared/agent-session/conversation-context/agent-session-compaction'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionWriteNoticeParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalFailure } from '#shared/agent-session/failures/agent-session-write-failure'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { structuredAgentSessionTurnFailure } from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import { storedConnectorAsker } from '#shared/connector-message-asker'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/items/journal-turn-opener-rows'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { refusalOf } from './external-conversation-chain'
import {
  callerFor,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'
import {
  compacted,
  compactFailed,
  commandRefused,
  deliveryOperationId,
  sayInOrcasWords
} from './external-conversation-direct-command'
import type { ExternalConversationSeamDeps } from './external-conversation-host'
import { allLinks, findLink, writeLink } from './external-conversation-links'
import { turnVerdictOf } from './external-conversation-reply-evidence'
import {
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

type Entry = NonNullable<ExternalConversationLink['compacting']>[number]

// A running chat's journal moves with every token.
const SETTLE_AFTER_MS = 500

const operationOf = (key: ConversationKey, deliveryId: string) =>
  deliveryOperationId(key, deliveryId).slice(-32)

export class Compactions {
  private readonly watches = new Map<string, () => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private moved = false
  private failed = false
  private readonly sending = new Set<string>()
  /** What an earlier run had begun: a plugin's inbox sends it again, as `id/2`. */
  private readonly begun: ReadonlySet<string>

  constructor(
    private readonly deps: Pick<
      ExternalConversationSeamDeps,
      'store' | 'flush' | 'repliesFilled'
    > & {
      chats: ConversationChatHost
    },
    private readonly signal: AbortSignal
  ) {
    const stopFollowing = deps.chats.onChanged(() => {
      this.unwatch()
      this.follow()
    })
    signal.addEventListener('abort', () => (stopFollowing(), this.unwatch()), { once: true })
    const owed = this.owed()
    this.begun = new Set(owed.map(({ link, entry }) => operationOf(link, entry.deliveryId)))
    if (owed.length > 0) {
      void deps.chats.ensure().then(
        () => this.follow(),
        () => undefined
      )
    }
  }

  /** Hands the chat its own `/compact`, in line behind its work; or the words for why it can't now. */
  async run(
    key: ConversationKey,
    sessionId: string,
    { asker, reply, deliveryId }: ConnectorMessage & { deliveryId: string },
    signal: AbortSignal,
    { instructions }: { instructions?: string }
  ): Promise<Delivery | string> {
    if (this.begun.has(operationOf(key, deliveryId))) {
      return { outcome: 'accepted', command: true }
    }
    const chat = await this.deps.chats.ensure()
    const conversation = chat?.deps.store.getConversation(sessionId)
    if (!chat || !conversation) {
      return refused('agent_not_reachable')
    }
    const messageId = createStructuredAgentSessionOperationId(randomUUID)
    const { account, bindingId } = reply!
    const entry = { messageId, sessionId, deliveryId, account, ...(bindingId ? { bindingId } : {}) }
    this.sending.add(messageId)
    this.keep(key, (entries) => [...entries, entry])
    let taken = false
    try {
      // On disk before the chat hears of it, so a quit in between is told too; unsaved, it does not run.
      await this.deps.flush()
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host: chat,
        sessionId,
        callerKey: callerFor({ sessionId }).callerKey,
        budgetMs: 0,
        turn: {
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: agentSessionCompactCommandText(instructions) }],
            origin: 'connector',
            asker: storedConnectorAsker(key.source, asker!),
            command: { name: 'compact', ...(instructions ? { instructions } : {}) }
          },
          operationId: messageId,
          expectedRuntimeFence: conversation.currentFence,
          delivery: 'queue',
          personsMessage: true,
          beforeRun: () => {
            if (signal.aborted) {
              throw new Error(refusalOf(signal))
            }
            taken = true
          }
        }
      })
      if (outcome.kind === 'refused') {
        this.drop(key, messageId)
        await this.save()
        return outcome.refusal.details?.reason === 'journalStorageFull'
          ? refused('disk_full')
          : commandRefused(
              agentSessionWriteNoticeParts(agentSessionRefusalFailure(outcome.refusal), 'compact')
            )
      }
    } catch {
      if (!taken) {
        this.drop(key, messageId)
        return refused(signal.aborted ? refusalOf(signal) : 'agent_not_reachable')
      }
    } finally {
      this.sending.delete(messageId)
    }
    this.follow()
    return { outcome: 'accepted', command: true }
  }

  /** The next message or reconnect tries an end again that could not be told. */
  readonly retry = (): void => {
    if (this.failed) {
      this.failed = false
      this.later()
    }
  }

  /** The deliveries whose `!compact` still waits or runs: no journal row names them. */
  readonly pending = (account: string): string[] =>
    this.owed().flatMap(({ entry }) => (entry.account === account ? [entry.deliveryId] : []))

  private readonly host = () => (this.signal.aborted ? null : this.deps.chats.current())
  private readonly follow = (): void => (this.watch(), this.later())
  private readonly owed = (): { link: ExternalConversationLink; entry: Entry }[] =>
    [...allLinks(this.deps.store)].flatMap(({ link }) =>
      (link.compacting ?? []).map((entry) => ({ link, entry }))
    )

  private keep(key: ConversationKey, change: (entries: Entry[]) => Entry[]): void {
    const linked = findLink(this.deps.store, key)
    if (linked) {
      const { compacting = [], ...link } = linked.link
      const next = change(compacting)
      writeLink(this.deps.store, linked.workspace, {
        ...link,
        ...(next.length > 0 ? { compacting: next } : {})
      })
    }
  }

  private readonly save = () =>
    this.deps.flush().catch((error) => console.warn('[connectors] save failed', error))

  private drop(key: ConversationKey, messageId: string): void {
    this.keep(key, (entries) => entries.filter((each) => each.messageId !== messageId))
  }

  /** Follows each chat that owes an end, and only those. */
  private readonly watch = (): void => {
    const chat = this.host()
    const owing = new Set(this.owed().map(({ entry }) => entry.sessionId))
    this.unwatch([...this.watches.keys()].filter((id) => !owing.has(id)))
    for (const id of chat ? owing : []) {
      if (!this.watches.has(id)) {
        const releases = [
          chat!.observeJournalPublications(id, this.later),
          // Its close moves no journal.
          chat!.subscribeTurnCompletions({
            id: `external-conversation-compact:${id}`,
            emit: () => {},
            onClosed: (closed) => void (closed === id && this.later())
          })
        ]
        this.watches.set(id, () => releases.forEach((release) => release()))
      }
    }
  }

  private unwatch(sessionIds: Iterable<string> = [...this.watches.keys()]): void {
    for (const id of sessionIds) {
      this.watches.get(id)?.()
      this.watches.delete(id)
    }
  }

  // One pass at a time, and one more for what came during it.
  private readonly later = (): void => {
    this.moved = true
    this.timer ??= setTimeout(async () => {
      this.moved = false
      await this.settle()
      this.timer = null
      this.watch()
      void (this.moved && this.later())
    }, SETTLE_AFTER_MS)
    this.timer.unref?.()
  }

  private async settle(): Promise<void> {
    const chat = this.host()
    for (const { link, entry } of chat ? this.owed() : []) {
      const { messageId, sessionId } = entry
      // One that can't be read or posted now holds up no other.
      try {
        // Whoever deleted the chat needs no answer about it.
        const gone = !chat!.deps.store.getConversation(sessionId)
        const end = gone || this.sending.has(messageId) ? null : await this.endOf(chat!, entry)
        if (this.signal.aborted) {
          return
        }
        if (end && !(await sayInOrcasWords(link, sessionId, entry, end.line, end.outcome))) {
          throw new Error('no reply outbox')
        }
        if (end || gone) {
          this.drop(link, messageId)
          // Before the line can be posted and forgotten: a quit in between would say it twice.
          await this.save()
          this.deps.repliesFilled()
        }
      } catch (error) {
        console.warn('[connectors] could not settle !compact', error)
        this.failed = true
      }
    }
  }

  /** What to say of how it ended; null while it waits in line or runs. */
  private async endOf(
    chat: ConversationChat,
    { messageId, sessionId }: Entry
  ): Promise<{ line: string; outcome?: 'failed' | 'cancelled' } | null> {
    // Its place in line first: one that starts in between is found as sent by the read after it.
    const { journal } = await chat.conversation(sessionId)
    const card = await journal.queuedMessages.get(messageId)
    if (card?.state === 'waiting') {
      // Held after its send failed, it waits for a press nobody in the chat app has: taken back.
      const held = card.holdReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED
      return held && (await journal.queuedMessages.withdraw([messageId])).length > 0
        ? { line: commandRefused(['notDoneCommand']), outcome: 'failed' }
        : null
    }
    // Before the read as well: a chat at rest starts nothing that an earlier run left behind.
    const working = (await chat.currentWork(sessionId))?.working()
    const reads = await chat.journalReads(sessionId)
    const { snapshot } = await reads.operationWindow({
      operationIds: [messageId],
      withoutToolOutput: true
    })
    const sent = snapshot.submissions.findLast(
      (each) => each.clientMessageId === messageId || each.queuedMessageId === messageId
    )
    const { openerIds } = await readJournalTurnOpenerRows(reads, snapshot.items)
    const turn = snapshot.items.findLast(({ body }) => {
      const opener = readAgentJournalTurn(body)?.userItemId
      return (
        sent &&
        opener &&
        (openerIds.get(opener) ?? opener) === agentJournalSubmissionKey(sent.clientMessageId)
      )
    })
    const running = turn && readAgentJournalTurn(turn.body)?.state === 'running'
    const starting = sent?.dispatchState === 'pending' || sent?.dispatchState === 'accepted'
    if (running || (!turn && starting && working)) {
      return null
    }
    const end = turn && turnVerdictOf(turn)
    if (end === 'success') {
      const rows = snapshot.items.flatMap(({ body, turnScope }) =>
        turnScope?.kind === 'turn' && turnScope.turnItemId === turn!.itemId ? [body] : []
      )
      // An agent that had nothing to do ends well too, with a warning in place of the summary.
      const skipped = rows.find((body) => body.kind === 'status' && body.tone === 'warning')
      const idle = !rows.some(isAgentSessionCompactionRow) && skipped?.kind === 'status'
      return { line: idle ? skipped.text : compacted() }
    }
    const failure = turn
      ? end === 'failure' && structuredAgentSessionTurnFailure(snapshot.items, turn.itemId)
      : readAgentSessionFailureFact(sent?.rejection)
    return failure
      ? { line: compactFailed(failure), outcome: 'failed' }
      : { line: compactFailed({ kind: 'compactionUnconfirmed' }), outcome: 'cancelled' }
  }
}
