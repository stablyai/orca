import type { BotUsageOrigin } from '#shared/agent-usage/analytics/bot-request-usage'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  getAutomationRunLastRunAt,
  type ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
import type { JournalUsageTurn } from '../../native-chat/agent-session-journal/chat-reads/journal-domain-usage-turns'
import type { UsageDispatch, UsageMail } from '../orchestration/db/dispatch-context/bot-usage-links'

export type UsageChat = {
  sessionId: string
  chatId: string
  botId: string | null
  maintenance: boolean
  provider: string
  handles: { provider: string; nativeId: string }[]
  turns: JournalUsageTurn[]
}

type Link = {
  origin: BotUsageOrigin
  parent?: string | null
  root?: string
  item?: string | null
  automation?: string | null
  attempt?: string | null
  retry?: boolean
}

export type UsageHistory = {
  chats: UsageChat[]
  runs: ReadonlyMap<string, ReadonlyAutomationRun>
  dispatches: ReadonlyMap<string, UsageDispatch>
  mail: ReadonlyMap<string, UsageMail>
}

export const turnKey = (sessionId: string, id: string) => JSON.stringify([sessionId, id])
export const dispatchKey = (id: string) => `dispatch:${id}`
export const runKey = (id: string) => `run:${id}`

export const usageRunStart = (run: ReadonlyAutomationRun) =>
  run.status.startsWith('skipped_')
    ? getAutomationRunLastRunAt(run)
    : (run.dispatchedAt ?? run.startedAt ?? run.createdAt)

const resultKey = (run: ReadonlyAutomationRun) =>
  agentJournalSubmissionKey(automationRunOperationId(run, 'run-result'))

/** Keep older runs only for an explicit turn or delayed delivery in the selected window. */
export function relevantUsageRuns(chats: UsageChat[], since: number) {
  const direct = new Set<string>()
  const openers = new Set<string>()
  const times = new Set<number>()
  for (const chat of chats) {
    for (const turn of chat.turns) {
      if (turn.runId) {
        direct.add(turn.runId)
      } else if (turn.opener) {
        const key = parseAgentJournalItemKey(turn.opener)
        const at =
          key?.provider === 'orca' ? parseAgentSessionOperationTimestamp(key.clientMessageId) : null
        if (at !== null && at < since) {
          times.add(at)
          openers.add(turn.opener)
        }
      }
    }
  }
  // The timestamp only narrows which operation IDs to derive. Match the entire key.
  return (run: ReadonlyAutomationRun) =>
    usageRunStart(run) >= since ||
    direct.has(run.id) ||
    (times.has(run.createdAt) && openers.has(resultKey(run)))
}

/** Each step has at most one proven predecessor. Only terminal roots create a request. */
export function requestLineage({ chats, runs, dispatches, mail }: UsageHistory) {
  const links = new Map<string, Link>()
  const results = new Map<string, string>()
  const openers = new Map<string, string | null>()
  for (const run of runs.values()) {
    const root = run.rerun?.originalRunId ?? run.id
    links.set(runKey(run.id), {
      origin: 'automation',
      root: runKey(root),
      automation: run.automationId,
      attempt: run.id,
      retry: !!run.rerun
    })
    results.set(resultKey(run), run.id)
  }
  for (const chat of chats) {
    for (const turn of chat.turns) {
      if (turn.opener) {
        const name = `${chat.sessionId}:${turn.opener}`
        openers.set(name, openers.has(name) ? null : turnKey(chat.sessionId, turn.id))
      }
    }
  }

  function fromMail(id: string): Link {
    const message = mail.get(id)
    if (message?.dispatch) {
      return { origin: 'report', parent: dispatchKey(message.dispatch) }
    }
    const sender = message?.senderTurn
    if (sender) {
      return {
        origin: message.reply ? 'reply' : 'question',
        parent: sender.startsWith('dispatch:') ? sender : openers.get(sender),
        item: message.item
      }
    }
    return message?.item
      ? {
          origin: message.reply ? 'reply' : 'item',
          item: message.item,
          root: `mail:${message.requestMessageId ?? id}`
        }
      : { origin: 'unassigned' }
  }

  for (const d of dispatches.values()) {
    const previous = d.retryOf ?? d.followUpOf ?? d.parent
    // Explicit handoffs and questions can name a different Item from the current chat.
    const source = !previous && d.mail ? fromMail(d.mail) : null
    const parent = previous
      ? dispatchKey(previous)
      : source
        ? source.parent
        : d.turnItem && d.turnSession
          ? turnKey(d.turnSession, d.turnItem)
          : null
    links.set(dispatchKey(d.id), {
      origin: 'worker',
      parent,
      root: source?.root,
      attempt: d.id,
      item: d.item ?? source?.item,
      retry: !!d.retryOf
    })
  }

  function turnLink(chat: UsageChat, turn: JournalUsageTurn, id: string): Link {
    if (turn.mixed) {
      return { origin: 'unassigned' }
    }
    if (turn.runId) {
      return (
        links.get(runKey(turn.runId)) ?? {
          origin: 'automation',
          root: runKey(turn.runId),
          automation: turn.automationId,
          attempt: turn.runId
        }
      )
    }
    if (turn.dispatchId) {
      return { origin: 'worker', parent: dispatchKey(turn.dispatchId), attempt: turn.dispatchId }
    }
    if (turn.parent) {
      return { origin: 'report', parent: turnKey(chat.sessionId, turn.parent) }
    }
    const result = turn.opener && results.get(turn.opener)
    if (result) {
      return { origin: 'report', parent: runKey(result) }
    }
    if (turn.mailIds.length) {
      return turn.mailIds.length === 1 ? fromMail(turn.mailIds[0]!) : { origin: 'unassigned' }
    }
    if (chat.maintenance) {
      return { origin: 'maintenance', root: id }
    }
    return turn.direct ? { origin: turn.direct, root: id } : { origin: 'unassigned' }
  }
  for (const chat of chats) {
    for (const turn of chat.turns) {
      const id = turnKey(chat.sessionId, turn.id)
      links.set(id, turnLink(chat, turn, id))
    }
  }
  return (key: string) => {
    const first = links.get(key)
    let link = first
    let item: string | null = null
    let conflictingItem = false
    const attempt = first?.attempt ?? null
    let retry = false
    // Corrupt cycles or a missing ancestor leave the request unassigned.
    for (let depth = 0; link && depth < 64; depth++) {
      if (link.item) {
        conflictingItem ||= item !== null && link.item !== item
        item = link.item
      }
      if (link.attempt === attempt) {
        retry ||= !!link.retry
      }
      if (!link.parent) {
        break
      }
      link = links.get(link.parent)
    }
    return {
      origin: first?.origin ?? 'unassigned',
      request: link?.root ?? null,
      item: conflictingItem ? null : item,
      automation: link?.automation ?? null,
      attempt,
      retry
    }
  }
}
