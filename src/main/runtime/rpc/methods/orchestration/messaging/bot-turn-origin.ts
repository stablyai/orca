// Where a bot's running turn's work started, read as cheaply as an optional answer allows: the newest
// turn by index alone and Orca's request records by id, so a person's thread or a handed-over
// request's place. Nothing reads the chat's history, its automation runs or its earlier record; an
// automation's prompt names no place here (its record can't say which thread its results answer).
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { isOwnerSourcedBotItemMail } from '#shared/bots/items/bot-item-owner'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  readBotActingTurnWithin,
  type BotActingTurn,
  type BotActingTurnLookups,
  type BotWakingPlace
} from '../../../../../bots/access/bot-request-asker'
import { requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import { requireStructuredHost } from '../../../../../bots/chats/bot-chat-session'
import type { BotItemDelegation } from '../../../../../bots/items/bot-item-delegation'
import {
  isCardSource,
  isSuppressedSlackAskTurn,
  verifyDirectSlackOrigin,
  type BotItemSlackOrigin
} from '../../../../../bots/items/bot-item-slack-origin'
import { readNewestBotActingTurn } from '../../../../../bots/turns/bot-acting-turn-read'
import {
  isRootTurnRecord,
  isRootUserMessage,
  turnMessages
} from '../../../../../bots/turns/bot-turn-messages'
import type { JournalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import { chatPaneKey } from '../../../../../external-conversations/external-conversation-chat'
import { localReplyAccount } from '../../../../../external-conversations/local-connector-replies'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import {
  knownHostInstallationId,
  loadOrCreateHostInstallationId
} from '../../../../hosts/platform-probe/host-descriptor'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { botRequestActsFor, requestIdsOfMail } from './bot-request-record'
import type { BotRequestRecord } from '../../../../../bots/requests/bot-request-view'
import { workspaceOfConversation } from '../../../../../bots/access/bot-stamped-askers'

async function readNewestTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string | null,
  fallback: 'slack' | 'always' | false = false
) {
  const seam = runtime.parts.bots.getExternalConversationSeam()
  const link = seam?.linkForSession?.(sessionId) ?? null
  const target = seam?.replyTarget(chatPaneKey(sessionId)) ?? null
  const conversation = target
    ? { ...target.key, ...(target.slackPlace ? { slackPlace: target.slackPlace } : {}) }
    : link
  const recordedRow = chatId
    ? db.botConversationActsFor.getBotConversationActsFor(chatId)
    : undefined
  const recorded = recordedRow?.actsFor
  const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
  const base = { latestTurns: 1, turnShape: true, anchorsOnly: true }
  const retry = fallback === 'always' || (fallback === 'slack' && isCardSource(link?.source))
  const { snapshot } = await reads.operationWindow({ ...base, indexedOnly: true }).catch((err) => {
    if (retry && err instanceof Error && err.name === 'JournalWindowNotIndexed') {
      return reads.operationWindow(base)
    }
    throw err
  })
  const requestIdsOf = (id: string) => requestIdsOfMail(db, id)
  const lookups: BotActingTurnLookups = {
    requestIdsOf,
    botRequestActsFor: (id) => botRequestActsFor(db, id),
    conversationActsFor: recorded ?? [],
    automationPlace: () => null,
    conversationWorkspaceId: conversation ? workspaceOfConversation(conversation) : null
  }
  const turn = readBotActingTurnWithin(snapshot.items, lookups, snapshot.submissions, null)!
  const last = snapshot.items.findLast(isRootTurnRecord)
  const msg = last ? null : snapshot.items.findLast(isRootUserMessage)
  const newestWindow = last
    ? (turnMessages(snapshot.items, snapshot.submissions, [last])[0] ?? [])
    : msg
      ? [msg]
      : []
  return { link, recorded, recordedRow, turn, newestWindow, requestIdsOf, reads, lookups }
}

function delegationChatRootOfHandle(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  handle: string | undefined,
  fallbackBotId: string
): string {
  let raw: string | null = null
  if (handle) {
    const parsed = parseOrcaSessionAddress(handle)
    if (parsed) {
      raw = parsed
    } else if (isOrcaSessionId(handle)) {
      raw = handle
    } else if (handle.startsWith('run:')) {
      const run = db.runs.getRun(handle.slice('run:'.length))
      raw = run ? currentRunCoordinatorOrcaSessionId(run) : null
    }
  }
  if (!raw) {
    raw =
      runtime.parts.bots.records.list().find((entry) => entry.id === fallbackBotId)
        ?.chatSessionId ?? null
  }
  return raw ? (runtime.parts.bots.botItems?.chatRootOf(raw) ?? raw) : ''
}

function parseBotRequestRecordJson(raw: string): BotRequestRecord | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sendBotRequest writes bot_requests.record as BotRequestRecord JSON.
    return JSON.parse(raw) as BotRequestRecord
  } catch {
    return null
  }
}

function localBotHandoffDelegation(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  requestId: string,
  targetBotId: string
): BotItemDelegation | null {
  const request = db.botRequests.getBotRequest(requestId)
  if (!request || request.purpose !== 'handoff' || !request.from_bot_id) {
    return null
  }
  if (request.from_bot_id === targetBotId) {
    return null
  }
  const record = parseBotRequestRecordJson(request.record)
  if (!record || record.fromPairedComputer !== undefined || record.group !== undefined) {
    return null
  }
  const message = db.inbox.getMessageById(requestId)
  return {
    handoffRequestId: requestId,
    fromBotId: request.from_bot_id,
    fromChatId: delegationChatRootOfHandle(runtime, db, message?.from_handle, request.from_bot_id)
  }
}

function hasOwnerItemMail(items: readonly AgentJournalRenderItem[]): boolean {
  return items.some(
    (item) => item.body.kind === 'message' && isOwnerSourcedBotItemMail(item.body.from)
  )
}

/** Walks back past worker-report turns to find the real opening turn and verify no owner item mail
 *  intervened between that opening turn and the current turn. */
async function readWidenedTurnForDelegation(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  lookups: BotActingTurnLookups
): Promise<{ turn: BotActingTurn; ownerItemMailIntervened: boolean }> {
  for (let newestTurns = 8; ; newestTurns *= 4) {
    const { snapshot, complete } = await reads.operationWindow({
      latestTurns: newestTurns,
      turnShape: true
    })
    const acting = readBotActingTurnWithin(
      snapshot.items,
      lookups,
      snapshot.submissions,
      complete ? null : newestTurns
    )
    if (!acting) {
      continue
    }
    const rootSeq = acting.rootItemId
      ? (snapshot.items.find((item) => item.itemId === acting.rootItemId)?.sequence ?? -1)
      : -1
    const sinceRoot = snapshot.items.filter((item) => item.sequence >= rootSeq)
    return { turn: acting, ownerItemMailIntervened: hasOwnerItemMail(sinceRoot) }
  }
}

async function handoffDelegationOfTurn(input: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  reads: Pick<JournalSqlReads, 'operationWindow'>
  lookups: BotActingTurnLookups
  turn: BotActingTurn
  newestWindow: readonly AgentJournalRenderItem[]
  delegatedFromRequestId: string | undefined
  botId: string | undefined
}): Promise<BotItemDelegation | null> {
  const { runtime, db, reads, lookups, turn, newestWindow, delegatedFromRequestId, botId } = input
  if (!botId || hasOwnerItemMail(newestWindow)) {
    return null
  }
  const direct = (candidate: BotActingTurn): BotItemDelegation | null => {
    if (
      candidate.typedByPerson === true ||
      candidate.typedByOwner === true ||
      candidate.automationRun === true
    ) {
      return null
    }
    for (const requestId of candidate.requestIds) {
      const delegation = localBotHandoffDelegation(runtime, db, requestId, botId)
      if (delegation) {
        return delegation
      }
    }
    return candidate.goesOn ? direct(candidate.goesOn) : null
  }
  // When the newest turn has its own non-agent opener, trust it alone — never leak an older
  // `--chat new` handoff onto a later direct human, connector, or automation turn.
  if (turn.rootItemId !== null && turn.readBack !== true) {
    return direct(turn)
  }
  // Agent-only newest turn (e.g. worker_done report): walk back to the real opening turn first.
  const widened = await readWidenedTurnForDelegation(reads, lookups).catch(() => null)
  if (!widened || widened.ownerItemMailIntervened) {
    return null
  }
  if (widened.turn.rootItemId !== null) {
    return direct(widened.turn)
  }
  // Only when the entire chat has zero non-agent openers and zero owner item mail may a `--chat new`
  // handoff chat fall back to its opening `delegated_from_request_id`.
  if (delegatedFromRequestId) {
    return localBotHandoffDelegation(runtime, db, delegatedFromRequestId, botId)
  }
  return null
}

/** The thread, issue or pull request the running turn's work started in; null when none, or when
 *  only reading the whole chat could tell (thrown as `JournalWindowNotIndexed`). */
export async function readBotTurnOrigin(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string
): Promise<BotWakingPlace | null> {
  return (await readBotTurnStart(runtime, db, sessionId, null)).place
}

/** `readBotTurnOrigin`, plus whom the turn acts for when that read is firm: a message opened the
 *  newest turn (not only a worker's report), and `chatId`'s record existed or an automation's run
 *  opened it. Null otherwise, and with no `chatId`. */
export async function readBotTurnStart(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  /** The chat's /clear root, whose record the turn reads by id. */
  chatId: string | null,
  botId?: string
): Promise<{
  place: BotWakingPlace | null
  actsFor: BotRequestAsker[] | null
  slackOrigin: BotItemSlackOrigin | null
  delegation: BotItemDelegation | null
}> {
  const mode = botId && chatId !== null ? 'always' : false
  const r = await readNewestTurn(runtime, db, sessionId, chatId, mode)
  const { turn, recorded, recordedRow } = r
  const firm =
    chatId !== null &&
    turn.rootItemId !== null &&
    turn.readBack !== true &&
    (recorded !== undefined || turn.automationRun === true)
  let slackOrigin: BotItemSlackOrigin | null = null
  if (botId && chatId !== null && r.link && isCardSource(r.link.source)) {
    try {
      const accountId =
        localReplyAccount(r.link) ??
        runtime.parts.bots.getConnectorCloud()?.signedInAccount() ??
        null
      const dir = accountId ? getProfileUserDataPath() : null
      const hostId = dir
        ? (knownHostInstallationId(dir) ?? (await loadOrCreateHostInstallationId(dir)))
        : null
      slackOrigin = verifyDirectSlackOrigin({
        accountId,
        hostId,
        botId,
        rootChatId: chatId,
        ...r
      })
    } catch {
      slackOrigin = null
    }
  }
  const delegation = await handoffDelegationOfTurn({
    runtime,
    db,
    reads: r.reads,
    lookups: r.lookups,
    turn,
    newestWindow: r.newestWindow,
    delegatedFromRequestId: recordedRow?.delegatedFromRequestId,
    botId
  })
  return {
    place: turn.originPlace ?? null,
    actsFor: firm ? requestAskersOf(turn) : null,
    slackOrigin,
    delegation
  }
}

/** Bot request ids handled by `sessionId`'s current acting turn (reads back past worker reports). */
export async function readCurrentTurnRequestIds(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string | null
): Promise<readonly string[]> {
  try {
    const { turn, reads, lookups } = await readNewestTurn(runtime, db, sessionId, chatId, 'always')
    if (turn.requestIds.length > 0 || turn.rootItemId !== null) {
      return turn.requestIds
    }
    return (await readNewestBotActingTurn(reads, lookups)).requestIds
  } catch {
    return []
  }
}

/** True when a `bots.items.set` ask on a Slack-origin item must be suppressed. */
export async function shouldSuppressSlackOriginAsk(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string,
  origin: BotItemSlackOrigin
): Promise<boolean> {
  try {
    const r = await readNewestTurn(runtime, db, sessionId, chatId, 'always')
    return isSuppressedSlackAskTurn({ origin, ...r })
  } catch {
    return true
  }
}
