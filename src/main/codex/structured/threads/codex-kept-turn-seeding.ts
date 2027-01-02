import { snapshotTools } from '../journal/codex-kept-replay'
import { matchCodexHelperReplies } from '../../history/journal-views/codex-history-replies'
import type {
  RestoredHelperReplies,
  CombinedHelper
} from '../../history/journal-views/codex-history-helper-import'
import type {
  CodexJournalTranslator,
  CodexKeptTurnState
} from '../journal/codex-structured-journal-contracts'
import { codexRefusedPromptIdentity } from '../journal/codex-frame-row-write'
import { codexTurnLifecycleIdentity } from '../journal/codex-structured-journal-translation-turns'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import {
  type CodexThreadItem,
  codexNonMessageIdentity,
  isCodexMessageItemType
} from '../items/codex-thread-item-identity'
import { settleKeptCodexHelperTurns, type KeptCodexTurn } from './codex-kept-turn-ordinals'
import type { rebuildKeptCodexHelpers } from './codex-kept-helper-rebuild'
import { codexCommandOutput } from '../items/codex-item-result-readers'
import { codexItemRunState } from '../items/codex-item-run-state'
import { appResourceUri } from '../mcp-apps/codex-mcp-apps'

/** The chat's saved row for one of its turns: its start and opener, as the live run wrote them. */
export type SavedTurnTiming = (
  turnId: string,
  empty: boolean
) => Promise<
  Omit<CodexKeptTurnState, 'id' | 'running'> & {
    savedOutcome?: ReturnType<typeof readAgentJournalTurnOutcome>
  }
>

/** A saved turn row's start and opener; none when unread (its end then writes Codex's facts). */
export function savedTurnTiming(
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'>,
  sessionId: string,
  threadId: string
): SavedTurnTiming {
  return async (turnId, empty) => {
    const key = agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
    const turn = readAgentJournalTurn((await reads.itemBody(key).catch(() => null)) ?? undefined)
    if (!turn) {
      return {}
    }
    const { startedAt, requestedAt, userItemId } = turn
    // The rebuild may already have imported the failure before its completion replays.
    const refusal =
      empty && (turn.state === 'running' || readAgentJournalTurnOutcome(turn) === 'failure')
        ? await reads
            .itemBody(agentJournalItemKey(codexRefusedPromptIdentity(threadId, turnId)))
            .catch(() => null)
        : null
    return {
      savedOutcome:
        turn.state === 'running' || turn.endInferred ? null : readAgentJournalTurnOutcome(turn),
      ...(refusal?.kind === 'status' ? { refusedPrompt: true as const } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      // Earliest: no opener read in this run can predate the one the live run saw.
      ...(requestedAt !== undefined && userItemId
        ? { requestOrigin: { requestedAt, sequence: 0, userItemId } }
        : {})
    }
  }
}

/** A latest turn's messages keep the live run's numbering; its running commands keep their rows. */
export function seedKeptTurn(
  translator: Pick<CodexJournalTranslator, 'seedTurnOrdinals' | 'seedRunningItems'>,
  turn: KeptCodexTurn
): void {
  const { threadId, turnId, items } = turn
  // A command still running (a background one outlives its turn) streams on after the reattach.
  const running = items.filter(
    (item) => item.type === 'commandExecution' && item.status === 'inProgress'
  )
  const identities = translator.seedRunningItems(threadId, turnId, running)
  turn.running = running.map((item, i) => ({ itemId: item.id, identity: identities[i]! }))
  // A turn that finished while detached still replays its last messages, numbered as live.
  translator.seedTurnOrdinals(
    threadId,
    turnId,
    items.filter((item) => isCodexMessageItemType(item.type)).map((item) => item.id)
  )
}

// A newer turn can be entirely saved while the repeated IDs were in older turns.
export function restoredRepliesFor(
  { threadId, turnId }: KeptCodexTurn,
  restored: ReadonlyMap<string, RestoredHelperReplies>,
  coalesced: ReadonlyMap<string, CombinedHelper>
): RestoredHelperReplies | undefined {
  const order = restored.get(threadId)
  const prior = order?.turnId === turnId ? order : undefined
  const latest = coalesced.get(threadId)
  if (!latest) {
    return prior
  }
  const last = Math.max(latest.saved?.get(turnId) ?? -1, latest.imported.get(turnId) ?? -1)
  return {
    turnId,
    reads: latest.reads,
    next: Math.max(last + 1, prior?.next ?? 0),
    positions: prior?.positions ?? new Map(),
    recover: latest.replies
  }
}

// The latest snapshot can have advanced since the full history read.
export async function seedKeptReplies(
  translator: Pick<CodexJournalTranslator, 'seedTurnOrdinals'>,
  { threadId, turnId, items }: KeptCodexTurn,
  order: RestoredHelperReplies,
  signal?: AbortSignal
) {
  const messages = items.filter((item) => isCodexMessageItemType(item.type))
  const ids = messages.map((item) => item.id)
  const seed = (slots: number[], next: number) => {
    // A reply may arrive after the snapshot but before the history import.
    const visible = new Set(ids)
    const assigned = new Set(slots)
    for (const [id, slot] of order.positions) {
      if (!visible.has(id) && !assigned.has(slot)) {
        ids.push(id)
        slots.push(slot)
      }
    }
    translator.seedTurnOrdinals(threadId, turnId, ids, { next, slots })
  }
  const byIndex = new Map(messages.entries())
  const check = () => signal?.throwIfAborted()
  const { replies } = await matchCodexHelperReplies(
    { threadId, turnId, reads: order.reads, live: true, signal, check },
    byIndex,
    messages.length,
    order.next - 1
  ).catch((error: unknown) => {
    // A failed reread must not let a live reply take a saved slot.
    let next = order.next
    const slots = ids.map((id) => order.positions.get(id) ?? next++)
    seed(slots, next)
    throw error
  })
  // The latest snapshot can carry a reply that was absent from the coalesced page.
  if (order.recover) {
    for (const { index, preserve, revision } of replies) {
      if (!preserve) {
        order.recover.set(ids[index]!, revision)
      }
    }
  }
  // A retry may replace a draft and continue. Keep a full transcript direct unless a saved ordinal shifted forward.
  if (
    messages.length >= order.next &&
    !(messages[0]?.type === 'userMessage' && replies.some(({ slot }) => slot === 0)) &&
    replies.every(
      ({ index, slot }) => (order.recover ? slot === index : slot <= index) || slot >= order.next
    )
  ) {
    return
  }
  const positions = new Map(replies.map(({ index, slot }) => [index, slot]))
  const used = new Set(positions.values())
  // A buffered start can have an ID before its text arrives.
  for (const [index, item] of byIndex) {
    const slot = order.positions.get(item.id)
    if (
      item.type === 'agentMessage' &&
      slot !== undefined &&
      !positions.has(index) &&
      !used.has(slot)
    ) {
      positions.set(index, slot)
      used.add(slot)
    }
  }
  let unused = order.next
  let furthest = -1
  const slots = messages.map((item, index) => {
    const assigned = positions.get(index)
    if (assigned !== undefined) {
      furthest = Math.max(furthest, assigned)
    }
    const slot =
      assigned ??
      (used.has(index) || (index < furthest && item.type === 'agentMessage') ? order.next : index)
    return slot < order.next ? slot : unused++
  })
  seed(slots, unused)
}

function replyKey({ threadId, turnId, items }: KeptCodexTurn) {
  let ordinal = 0
  for (const { type } of items) {
    if (type === 'agentMessage') {
      break
    }
    ordinal += Number(type === 'userMessage')
  }
  return agentJournalItemKey({ provider: 'codex', threadId, turnId, ordinal })
}

// A helper message identifies its turn even when the parent listing timed out.
export async function verifyTurns(
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'savedItemIds'> | undefined,
  turns: KeptCodexTurn[],
  { helpers, unrebuilt, inheritedBy }: Awaited<ReturnType<typeof rebuildKeptCodexHelpers>>,
  runs?: ReadonlyMap<string, string>
) {
  const keys = turns
    .filter(({ threadId }) => unrebuilt.has(threadId) && !inheritedBy(threadId))
    .map(replyKey)
  const stored = keys.length ? await reads?.savedItemIds(keys).catch(() => []) : []
  const confirmed = new Set(stored)
  const claimed = new Set(helpers)
  const current = turns.filter((turn) => {
    if (!claimed.has(turn.threadId) || turn.status === 'inProgress') {
      return true
    }
    const copied = inheritedBy(turn.threadId)?.has(turn.turnId)
    return copied === undefined
      ? runs?.get(turn.threadId) === turn.turnId || confirmed.has(replyKey(turn))
      : !copied
  })
  return { confirmed, current }
}

/** Whether history shows this item's end, which its saved row may still lack. */
function helperItemEnded(
  { threadId, turnId }: KeptCodexTurn,
  item: CodexThreadItem,
  {
    imported,
    retry,
    running
  }: {
    imported?: CombinedHelper
    retry: ReadonlySet<string>
    running?: ReadonlySet<string>
  }
): boolean {
  const savedLength = imported?.commands.get(
    agentJournalItemKey(codexNonMessageIdentity(threadId, turnId, item.id))
  )
  if (retry.has(threadId) && item.status !== 'inProgress') {
    return true
  }
  if (imported && item.type === 'agentMessage' && imported.replies.has(item.id)) {
    return true
  }
  if (imported && item.type === 'fileChange' && item.status === 'completed') {
    return true
  }
  if (!snapshotTools.includes(item.type) || codexItemRunState(item) === 'running') {
    return false
  }
  if (running?.has(`${threadId}\u0000${item.id}`)) {
    return true
  }
  if (!imported) {
    return false
  }
  return (
    savedLength === undefined ||
    (item.type === 'commandExecution' && (codexCommandOutput(item)?.length ?? 0) > savedLength)
  )
}

export function settleRestoredHelpers(
  {
    translator,
    sessionId,
    threadId: primary
  }: {
    translator: CodexJournalTranslator
    sessionId: string
    threadId: string
  },
  turns: KeptCodexTurn[],
  { helpers, unrebuilt, inheritedBy, retry }: Awaited<ReturnType<typeof rebuildKeptCodexHelpers>>,
  coalesced: ReadonlyMap<string, CombinedHelper>,
  confirmed: ReadonlySet<string>,
  running?: ReadonlySet<string>
) {
  const claimed = new Set(helpers)
  const settle: KeptCodexTurn[] = []
  for (const turn of turns) {
    const { threadId, turnId, status, items } = turn
    if (
      threadId === primary ||
      status == null ||
      status === 'inProgress' ||
      !claimed.has(threadId)
    ) {
      continue
    }
    const inherited = inheritedBy(threadId)?.has(turnId)
    if (unrebuilt.has(threadId) && (inherited === false || confirmed.has(replyKey(turn)))) {
      settle.push(turn)
      continue
    }
    // When parent turns are unknown, finish only saved tools, never a copied reply.
    const saved =
      inherited === undefined && running
        ? items.filter(
            ({ type, id }) => !isCodexMessageItemType(type) && running.has(`${threadId}\u0000${id}`)
          )
        : []
    if (!inherited) {
      const imported = inherited === false ? coalesced.get(threadId) : undefined
      const restored = { imported, retry, running }
      for (const item of items) {
        const ended = helperItemEnded(turn, item, restored)
        if (
          ended ||
          (inherited === false &&
            item.type === 'mcpToolCall' &&
            item.status === 'completed' &&
            appResourceUri(item))
        ) {
          translator.handle({
            type: 'notification',
            sessionId,
            threadId,
            method: 'item/completed',
            helperSnapshot: inherited === undefined ? 'running' : ended ? 'recover' : 'capture',
            helperRevision:
              item.type === 'agentMessage' ? imported?.replies.get(item.id) : undefined,
            params: { threadId, turnId, item }
          })
        }
      }
    }
    if (
      saved.length ||
      retry.has(threadId) ||
      items.some((item) => item.status === 'inProgress') ||
      (!inherited && coalesced.has(threadId) && (turn.error != null || status === 'failed'))
    ) {
      settle.push({ ...turn, items: saved.filter(({ type }) => !snapshotTools.includes(type)) })
    }
  }
  settleKeptCodexHelperTurns(translator, sessionId, primary, settle)
}

export function withBackgroundCommands(
  available: KeptCodexTurn[],
  current: KeptCodexTurn[],
  settled?: ReadonlySet<string>
) {
  const active = new Set(current)
  return available.flatMap((turn) => {
    if (active.has(turn)) {
      return [settled?.has(turn.threadId) ? { ...turn, settledBefore: true } : turn]
    }
    // A finished turn can leave a command running. Keep its process ID for Stop.
    const items = turn.items.filter(
      (item) => item.type === 'commandExecution' && item.status === 'inProgress'
    )
    return turn.status !== 'inProgress' && items.length
      ? [{ ...turn, items, settledBefore: true }]
      : []
  })
}
