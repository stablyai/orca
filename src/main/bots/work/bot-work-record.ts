// A bot's work record: which worker each conversation's code work went to, checked against
// orchestration on every use. A row closes only on proof; anything unknown keeps it.
import type { BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotWorkerSummary } from '#shared/bots/work/bot-work-list'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { ownPullRequest } from './bot-work-pr-match'
import type { BotWorkPullRequest } from '#shared/bots/work/bot-work-pull-request'
import type { BotWorkAddress, BotWorkHost, BotWorkRow } from './bot-work-store'
import { botWorkTurnNote, cleanBotWorkText } from './bot-work-turn-note'
import {
  groupBotWorkRowsByHost,
  readBotWorkHostRows,
  streamBotWorkRowBatches,
  type BotWorkCloseEntry,
  type BotWorkReadMode
} from './bot-work-row-read'
import type { BotTurnAddress, BotWorkCheck, BotWorkRecordDeps } from './bot-work-types'

export type { BotTurnAddress, BotWorkWorker, BotWorkWorkspace } from './bot-work-types'

// A stalled host never holds a message back: past this, the turn goes without a note.
export const BOT_WORK_NOTE_TIMEOUT_MS = 1_500
// Bound per-dispatch continuation tracking; older reads conservatively defer superseded closes.
const MAX_CONTINUED_DISPATCHES = 4_096

export class BotWorkRecord {
  private committedStarts = 0
  // Each session's current turn, as its handover named it; cleared when the turn ends.
  private readonly turns = new Map<string, Promise<BotTurnAddress | null>>()
  private reopenSeq = 0
  private evictedReopenSeq = 0
  private readonly continuedAt = new Map<string, number>()

  constructor(private readonly deps: BotWorkRecordDeps) {}

  /** The dispatch notice can precede this worker appearing in listActive. */
  get startRevision(): number {
    return this.committedStarts
  }

  /** A person's message started a turn, with or without attachments: it names the turn's
   *  conversation. */
  handedOver(sessionId: string, message: Pick<AgentJournalMessageItem, 'origin'>): void {
    this.turns.set(
      sessionId,
      this.deps.turnAddress(sessionId, message).catch(() => null)
    )
  }

  /** The conversation a session's current turn came from, as its handover named it; null for a turn
   *  no person's message handed over (an automation run). A wrong conversation is worse than none. */
  turnOf(sessionId: string): Promise<BotTurnAddress | null> {
    return this.turns.get(sessionId) ?? Promise.resolve(null)
  }

  /** A turn ended; the next one names its own conversation. */
  turnEnded(sessionId: string): void {
    this.turns.delete(sessionId)
  }

  /** A worker a bot's turn started becomes its conversation's (or chat's) current row: the newest work wins the
   *  thread's follow-ups, and the row it replaces stays live for its PR. A follow-up of any of the
   *  conversation's workers records nothing. */
  async started(
    turn: BotTurnAddress,
    start: { taskId: string; dispatchId: string; host: BotWorkHost }
  ): Promise<void> {
    const bind = { ...turn, ...start }
    const store = this.deps.store()
    const rows = await store.addressRows(turn.botId, turn.address)
    if (rows.some((row) => row.dispatchId === start.dispatchId)) {
      return
    }
    const workers =
      rows.length > 0
        ? await this.deps.workers(rows.map((row) => row.dispatchId)).catch(() => null)
        : null
    if (rows.some((row) => workers?.get(row.dispatchId)?.dispatchId === start.dispatchId)) {
      return
    }
    // One transaction in the worker: starts and closes landing meanwhile are each seen in turn.
    if (await store.makeCurrent(bind)) {
      this.committedStarts++
    }
  }

  /** Reopens superseded rows for a continued worker lineage without touching any current row. */
  reopenSuperseded(dispatchIds: readonly string[]): Promise<number> {
    if (dispatchIds.length === 0) {
      return Promise.resolve(0)
    }
    this.noteContinued(dispatchIds)
    return this.deps.store().reopenSuperseded(dispatchIds)
  }

  private noteContinued(dispatchIds: readonly string[]): void {
    this.reopenSeq += 1
    for (const id of dispatchIds) {
      this.continuedAt.delete(id)
      this.continuedAt.set(id, this.reopenSeq)
      if (this.continuedAt.size > MAX_CONTINUED_DISPATCHES) {
        const oldest = this.continuedAt.entries().next()
        if (!oldest.done) {
          this.continuedAt.delete(oldest.value[0])
          this.evictedReopenSeq = Math.max(this.evictedReopenSeq, oldest.value[1])
        }
      }
    }
  }

  private wasContinuedSince(dispatchId: string, sinceSeq: number): boolean {
    if (this.reopenSeq === sinceSeq) {
      return false
    }
    if (sinceSeq < this.evictedReopenSeq) {
      return true
    }
    const seq = this.continuedAt.get(dispatchId)
    return seq !== undefined && seq > sinceSeq
  }

  /** Whether the record still holds any worker the bot started. */
  hasStarted(botId: string): Promise<boolean> {
    return this.deps.store().hasAny(botId)
  }

  /** Validates a live row, closing it on proof; null once it is closed, by this or anyone. */
  async check(row: BotWorkRow): Promise<BotWorkCheck | null> {
    for await (const checked of this.checkAll([row])) {
      return checked
    }
    return null
  }

  private async closeBatchBestEffort(
    entries: readonly BotWorkCloseEntry[],
    sinceSeq: number
  ): Promise<void> {
    const toClose = entries.filter(
      (entry) =>
        entry.reason !== 'superseded' || !this.wasContinuedSince(entry.ref.dispatchId, sinceSeq)
    )
    if (toClose.length === 0) {
      return
    }
    // A failed close leaves the rows live for the next read; the other rows still count.
    await this.deps
      .store()
      .closeBatch(toClose)
      .catch(() => {})
  }

  /** Validates live rows with one worker read per host and batched store checks, closing each on
   *  proof; yields surviving rows incrementally as workspaces resolve so slow reads never block PRs. */
  async *checkAll(rows: readonly BotWorkRow[]): AsyncGenerator<BotWorkCheck> {
    if (rows.length === 0) {
      return
    }
    const sinceSeq = this.reopenSeq
    const workspace = this.deps.workspaces()
    const readDeps = {
      workers: this.deps.workers,
      closeBatch: (entries: readonly BotWorkCloseEntry[]) =>
        this.closeBatchBestEffort(entries, sinceSeq)
    }
    for await (const batch of streamBotWorkRowBatches(readDeps, rows, workspace, 'all')) {
      // The reads await, and a close may have landed meanwhile.
      const open = await this.deps.store().isOpenBatch(batch.map((entry) => entry.row))
      for (let i = 0; i < batch.length; i += 1) {
        if (open[i]) {
          yield batch[i]!
        }
      }
    }
  }

  /** What a turn from a conversation with live work is told: which worker to send follow-ups to. */
  async turnNote(
    sessionId: string,
    message: Pick<AgentJournalMessageItem, 'origin'>,
    choices: (botId: string) => BotWorkChoices | undefined
  ): Promise<string | null> {
    this.handedOver(sessionId, message)
    const turn = await this.turnOf(sessionId)
    const read = async () => {
      const live = turn && (await this.deps.store().live(turn.botId, turn.address))
      return live ? this.check(live) : null
    }
    // The store's read is within the wait too: a stalled worker never holds the turn back.
    const checked = turn && (await withTimeout(read(), BOT_WORK_NOTE_TIMEOUT_MS, null))
    const how = checked && choices(checked.row.botId)
    return how ? botWorkTurnNote(checked, this.deps.cliCommand?.(sessionId), how) : null
  }

  private async listRows(botId: string, mode: BotWorkReadMode): Promise<BotWorkerSummary[]> {
    const sinceSeq = this.reopenSeq
    const rows = await this.deps.store().liveRows(botId)
    if (rows.length === 0) {
      return []
    }
    const workspace = this.deps.workspaces()
    const readDeps = {
      workers: this.deps.workers,
      closeBatch: (entries: readonly BotWorkCloseEntry[]) =>
        this.closeBatchBestEffort(entries, sinceSeq)
    }
    const hostResults = await Promise.all(
      [...groupBotWorkRowsByHost(rows).values()].map((hostRows) =>
        readBotWorkHostRows(readDeps, hostRows, workspace, mode)
      )
    )
    const byRow = new Map<BotWorkRow, BotWorkCheck>()
    for (const hostLive of hostResults) {
      for (const entry of hostLive) {
        byRow.set(entry.row, entry)
      }
    }
    const ordered: BotWorkCheck[] = []
    for (const row of rows) {
      const check = byRow.get(row)
      if (check) {
        ordered.push(check)
      }
    }
    if (ordered.length === 0) {
      return []
    }
    // One batched open-check across every surviving row after async worker/workspace reads.
    const open = await this.deps.store().isOpenBatch(ordered.map((entry) => entry.row))
    const items: BotWorkerSummary[] = []
    for (let i = 0; i < ordered.length; i += 1) {
      if (!open[i]) {
        continue
      }
      const { row, worker, workspace: found } = ordered[i]
      // A chat's own name; a connector conversation's only when its connector asked.
      const linked =
        row.askedInApp && row.address.source !== 'chat'
          ? null
          : this.deps.conversationTitle(row.address)
      const title = linked ? cleanBotWorkText(linked) : null
      items.push({
        id: row.rowId,
        title: cleanBotWorkText(worker?.title ?? `dispatch:${row.dispatchId}`),
        agent: worker?.agent ?? null,
        state: worker?.state ?? null,
        ...(worker?.idle ? { idle: true } : {}),
        ...(worker?.waitsOnBackground ? { waitsOnBackground: true } : {}),
        ...(worker?.state === 'working' && worker.progressNote
          ? {
              progressNote: cleanBotWorkText(worker.progressNote),
              progressUpdatedAt: worker.progressUpdatedAt ?? null
            }
          : {}),
        dispatchId: worker?.dispatchId ?? row.dispatchId,
        workspace: found ? cleanBotWorkText(found.name) : null,
        server: worker?.hostName ? cleanBotWorkText(worker.hostName) : null,
        pr: found ? ownPullRequest(found) : null,
        startedAt: worker?.startedAt ?? null,
        source: {
          source: row.askedInApp || row.address.source === 'chat' ? 'app' : row.address.source,
          title
        }
      })
    }
    return items
  }

  /** The work a bot started that is still its conversations', newest first. */
  list(botId: string): Promise<BotWorkerSummary[]> {
    return this.listRows(botId, 'all')
  }

  /** Only the live workers and completed workers with an open/draft PR needed for turn context,
   *  skipping remote workspace RPCs and workspaces of rows active-work never shows. */
  listActive(botId: string): Promise<BotWorkerSummary[]> {
    return this.listRows(botId, 'active')
  }

  /** The pull requests a conversation's live work opened, as its workspaces' rows show them; read
   *  within the note's wait, so a turn's end never waits long on a host. */
  async pullRequests(
    botId: string,
    address: BotWorkAddress,
    max: number
  ): Promise<BotWorkPullRequest[]> {
    const found: BotWorkPullRequest[] = []
    const read = async () => {
      for await (const { workspace } of this.checkAll(
        await this.deps.store().addressRows(botId, address)
      )) {
        const pr = workspace && ownPullRequest(workspace)
        if (pr && found.length < max) {
          found.push(pr)
        }
      }
    }
    await withTimeout(read(), BOT_WORK_NOTE_TIMEOUT_MS, undefined)
    return [...found]
  }

  /** Closes live rows and prevents retired superseded rows from reopening for this conversation. */
  async forget(sessionId: string, fallbackBotId?: string): Promise<boolean> {
    const turn: Pick<BotTurnAddress, 'botId' | 'address'> | null =
      (await this.turnOf(sessionId)) ??
      (fallbackBotId
        ? { botId: fallbackBotId, address: { source: 'chat', externalId: sessionId } }
        : null)
    return turn ? (await this.deps.store().forgetAddress(turn.botId, turn.address)) > 0 : false
  }

  /** A deleted bot's rows; never rejects, so its caller needn't wait. Rows a failure leaves open
   *  name a bot no lookup lists, so nothing reads them. */
  async forgetBot(botId: string): Promise<void> {
    try {
      const store = this.deps.store()
      const rows = await store.liveRows(botId)
      if (rows.length > 0) {
        await store.closeBatch(rows.map((row) => ({ ref: row, reason: 'bot_gone' })))
      }
    } catch (error) {
      console.warn('[bots] closing a deleted bot work failed', error)
    }
  }
}
