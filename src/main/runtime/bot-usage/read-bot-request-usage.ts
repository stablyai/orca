import { access } from 'node:fs/promises'
import { isFileMissing } from '#shared/errors/errno-code'
import type {
  BotRequestUsage,
  BotUsageRange
} from '#shared/agent-usage/analytics/bot-request-usage'
import type { ReadonlyAutomationRun } from '#shared/automations/history/automation-run'
import { compareAutomationRunsNewestFirst } from '#shared/automations/history/automation-run-cursor'
import type { StoredAutomationRun } from '../../automations/run-history/automation-run-bot'
import { folderIdOfSelector, folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { requireStructuredHost } from '../../bots/hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../orca-runtime'
import { createChatOrcaSessionIdResolver } from '../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { conversationRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import type { UsageDispatch, UsageMail } from '../orchestration/db/dispatch-context/bot-usage-links'
import { orchestrationReader } from '../orchestration/db/reader-worker/orchestration-reader-client'
import { readHostTurnMeasurements } from '../../usage/host-usage-analytics'
import { formatLocalDay, shiftDay } from '../../usage/reporting/range-query/usage-calendar-range'
import { buildBotRequestReport } from './bot-request-report'
import {
  dispatchKey,
  relevantUsageRuns,
  runKey,
  usageRunStart,
  type UsageChat
} from './request-lineage'
import {
  MAX_USAGE_SESSIONS,
  type ProviderMeasurements,
  type UsageProvider
} from '../../usage/bot-requests/turn-measurements'

const MAX_RUNS = 1_000
const MAX_DISPATCHES = 3_000
const MAX_TURNS = 2_000
const MAX_CHAT_TURNS = 300
const MAX_MAIL = 4_000

function workerOwner(
  d: UsageDispatch,
  dispatches: Map<string, UsageDispatch>,
  homes: Map<string, string>
) {
  let current: UsageDispatch | undefined = d
  for (let depth = 0; current && depth < 64; depth++) {
    const parent: string | null = current.retryOf ?? current.followUpOf ?? current.parent
    if (!parent) {
      return current.creator ? homes.get(current.creator) : undefined
    }
    current = dispatches.get(parent)
  }
  return undefined
}

async function measurements(
  providerId: UsageProvider,
  chats: UsageChat[],
  from: string,
  through: string
): Promise<ProviderMeasurements> {
  const ids = new Set<string>()
  for (const chat of chats) {
    for (const handle of chat.handles) {
      if (handle.provider === providerId && handle.nativeId && handle.nativeId.length <= 512) {
        ids.add(handle.nativeId)
      }
    }
  }
  const sessionIds = [...ids].slice(0, MAX_USAGE_SESSIONS)
  const result = await readHostTurnMeasurements({ providerId, sessionIds, from, through })
  return { ...result, truncated: result.truncated || ids.size > sessionIds.length }
}

/** A host without orchestration history has no database yet. Opening Stats must leave it that way. */
async function readWorkers(path: string, signal?: AbortSignal) {
  try {
    await access(path)
    const result = await orchestrationReader().readFile(
      path,
      'botUsageDispatches',
      { limit: MAX_DISPATCHES },
      signal
    )
    return { ...result, path }
  } catch (error) {
    signal?.throwIfAborted()
    return {
      dispatches: new Map<string, UsageDispatch>(),
      truncated: !isFileMissing(error),
      path: null
    }
  }
}

async function readChatLinks(
  path: string | null,
  chats: UsageChat[],
  mailIds: Set<string>,
  signal?: AbortSignal
) {
  const chatIds = chats.flatMap((chat) => (chat.botId ? [chat.chatId] : []))
  if (!path || (!chatIds.length && !mailIds.size)) {
    return { workerChats: new Set<string>(), mail: new Map<string, UsageMail>() }
  }
  try {
    return await orchestrationReader().readFile(
      path,
      'botUsageLinks',
      { chatIds, messageIds: [...mailIds] },
      signal
    )
  } catch {
    signal?.throwIfAborted()
    return { workerChats: null, mail: null }
  }
}

function readAutomationRuns(
  runtime: OrcaRuntimeService,
  owners: Map<string, string>,
  chats: UsageChat[],
  since: number
) {
  const runs = new Map<string, ReadonlyAutomationRun>()
  const snapshot: readonly StoredAutomationRun[] = runtime.parts.host
    .requireStore()
    .getAutomationRunsSnapshot()
  const relevant = relevantUsageRuns(chats, since)
  const history = snapshot.filter((run) => {
    if (!relevant(run)) {
      return false
    }
    if (run.botIdAtAdmission !== undefined) {
      return run.botIdAtAdmission !== null
    }
    // Older project automations could also launch a chat. A bot ran in its home folder.
    if (run.resultsTo || (run.chatSessionId && owners.has(run.chatSessionId))) {
      return true
    }
    return (
      run.sessionKind === 'chat' &&
      !run.runContext &&
      (!run.workspaceId || folderIdOfSelector(run.workspaceId) !== undefined)
    )
  })
  if (history.length > MAX_RUNS) {
    history.sort(
      (a, b) => usageRunStart(b) - usageRunStart(a) || compareAutomationRunsNewestFirst(a, b)
    )
  }
  for (const run of history.slice(0, MAX_RUNS)) {
    const bot = run.botIdAtAdmission ?? (run.chatSessionId && owners.get(run.chatSessionId))
    runs.set(run.id, run)
    if (bot) {
      owners.set(runKey(run.id), bot)
    }
  }
  return { runs, truncated: history.length > MAX_RUNS }
}

export async function readBotRequestUsage(
  runtime: OrcaRuntimeService,
  range: BotUsageRange,
  signal?: AbortSignal
): Promise<BotRequestUsage> {
  const through = formatLocalDay(new Date())
  const from = shiftDay(through, range === '7d' ? -6 : range === '30d' ? -29 : -89)
  const since = new Date(`${from}T00:00:00`).getTime()
  const bots = runtime.parts.bots.records.list()
  const host = await requireStructuredHost(runtime)
  const store = conversationRecordReader(host.deps.store)
  const root = createChatOrcaSessionIdResolver(store)
  const homes = new Map<string, string>(
    bots.map((b) => [folderWorkspaceKey(b.folderWorkspaceId), b.id])
  )
  const records = store.listRecords()
  const owners = new Map<string, string>()
  const maintenance = new Set<string>()
  const { lookAround } = runtime.parts.bots
  for (const record of records) {
    const id = record.sessionId
    const background = lookAround.botOfLook(id) ?? lookAround.botOfTidyUp(id)
    const bot = background ?? homes.get(record.location.workspaceId ?? '')
    if (bot) {
      owners.set(id, bot)
      owners.set(root(id), bot)
      if (background) {
        maintenance.add(id)
      }
    }
  }
  signal?.throwIfAborted()
  const history = await readWorkers(runtime.parts.orchestration.orchestrationDbPath(), signal)
  let truncated = history.truncated
  const dispatches = new Map<string, UsageDispatch>()
  const assignees = new Set<string>()
  for (const d of history.dispatches.values()) {
    const bot = workerOwner(d, history.dispatches, owners)
    if (!bot) {
      continue
    }
    dispatches.set(d.id, d)
    owners.set(dispatchKey(d.id), bot)
    if (d.assignee) {
      assignees.add(d.assignee)
    }
  }
  const chats: UsageChat[] = []
  const active = new Set<string>()
  const recent = records
    .filter(({ sessionId, lastTurn, updatedAt }) => {
      const running =
        lastTurn?.state === 'open' || host.publishedWork(sessionId)?.activeTurn != null
      if (!running && updatedAt < since) {
        return false
      }
      if (!owners.has(sessionId) && (!assignees.size || !assignees.has(root(sessionId)))) {
        return false
      }
      if (running) {
        active.add(sessionId)
      }
      return true
    })
    .sort(
      (a, b) =>
        Number(active.has(b.sessionId)) - Number(active.has(a.sessionId)) ||
        b.updatedAt - a.updatedAt
    )
  for (const record of recent.slice(0, MAX_USAGE_SESSIONS)) {
    const sessionId = record.sessionId
    const chatId = root(sessionId)
    const handles = record.providerHandleChain.map(({ handle }) => ({
      provider: handle.agent,
      nativeId: handle.nativeId
    }))
    chats.push({
      sessionId,
      chatId,
      botId: owners.get(sessionId) ?? null,
      handles: [...handles, ...(record.pastConversations ?? [])],
      maintenance: maintenance.has(sessionId),
      provider: record.provider,
      turns: []
    })
  }
  truncated ||= recent.length > chats.length
  const codex = await measurements('codex', chats, from, through)
  signal?.throwIfAborted()
  const claude = await measurements('claude', chats, from, through)
  const claudeKeys = new Map<string, string[]>()
  for (const row of claude.rows) {
    const keys = claudeKeys.get(row.sessionId) ?? []
    keys.push(row.key)
    claudeKeys.set(row.sessionId, keys)
  }
  const mailIds = new Set<string>()
  for (const d of dispatches.values()) {
    if (d.mail) {
      mailIds.add(d.mail)
    }
  }
  let remaining = MAX_TURNS
  for (const chat of chats) {
    signal?.throwIfAborted()
    if (remaining === 0 && truncated) {
      break
    }
    try {
      const reads = await host.journalReads(chat.sessionId)
      const result = await reads.usageTurns({
        since,
        limit: Math.min(remaining, MAX_CHAT_TURNS),
        claudeKeys: remaining
          ? chat.handles.flatMap((h) =>
              h.provider === 'claude' ? (claudeKeys.get(h.nativeId) ?? []) : []
            )
          : []
      })
      truncated ||= result.truncated
      chat.turns = result.turns
      remaining -= chat.turns.length
      for (const turn of chat.turns) {
        for (const id of turn.mailIds) {
          if (mailIds.size < MAX_MAIL) {
            mailIds.add(id)
          } else {
            truncated = true
          }
        }
      }
    } catch {
      // One expired or unreadable journal cannot erase the rest of the report.
      truncated = true
    }
  }
  signal?.throwIfAborted()
  const links = await readChatLinks(history.path, chats, mailIds, signal)
  const workerChats = links.workerChats ?? assignees
  for (const chat of chats) {
    if (workerChats.has(chat.chatId)) {
      chat.botId = null
    }
  }
  const automation = readAutomationRuns(runtime, owners, chats, since)
  return buildBotRequestReport({
    bots,
    owners,
    chats,
    runs: automation.runs,
    dispatches,
    mail: links.mail ?? new Map(),
    measurements: { claude, codex },
    from,
    through,
    truncated: truncated || automation.truncated || !links.mail
  })
}
