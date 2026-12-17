// Stand-in RPC handlers for item mutations, MCP tools, chats, create-offer, look-around, new-chat, and memory forget.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dropBotMemoryFact } from '../../shared/bot-memory-lines'
import { BOT_ITEM_LIMITS, type BotItem, type BotItemLinkView } from '../../shared/bots/bot-items'
import { botItemQuestionView } from '../../shared/bots/bot-item-question-view'
import { RuntimeClientError } from '../runtime/connection/types'
import type { StandInIo } from '../bot-orchestration-eval/bot-orchestration-eval-orca'
import type { EvalHostState } from './bot-automation-eval-host'

type SeedItem = NonNullable<EvalHostState['items']>[number]
type SeedItemStatus = NonNullable<SeedItem['status']>

const VALID_STATUSES: readonly SeedItemStatus[] = [
  'planned',
  'working',
  'waiting',
  'needs_you',
  'done',
  'canceled'
]

function parseItemStatus(raw: unknown): SeedItemStatus | undefined {
  return VALID_STATUSES.find((status) => status === raw)
}

function validateWaitNote(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--status waiting needs --note '<what it waits on>'."
    )
  }
  if (/[\r\n]/.test(text) || text.length > BOT_ITEM_LIMITS.wait) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Keep the wait to one line (up to ${BOT_ITEM_LIMITS.wait} characters); put details in --comment.`
    )
  }
  return text
}

function botHomeMemoryPath(): string {
  const statePath = process.env.ORCA_EVAL_STATE ?? ''
  const base = statePath ? dirname(statePath).replace(/-eval$/, '') : process.cwd()
  return join(base, 'MEMORY.md')
}

function toBotItem(state: EvalHostState, entry: SeedItem): BotItem {
  const bot = state.bots[0]!
  return {
    uid: `item-${entry.number}`,
    number: entry.number,
    owner: { botId: bot.id, name: bot.name },
    title: entry.title,
    description: null,
    doneMeans: null,
    status: entry.status ?? 'working',
    chat: { id: 'chat-home', kind: 'home', title: null },
    madeBy: null,
    question: entry.question ?? null,
    closeNote: entry.closeNote ?? null,
    wait: entry.wait ? { text: entry.wait, at: 0 } : null,
    links: entry.links ?? [],
    version: entry.version ?? 1,
    lastEventId: entry.events?.at(-1)?.id ?? 'e1',
    othersLastEventId: entry.events?.at(-1)?.id ?? 'e1',
    snoozedUntil: null,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    closedAt: entry.status === 'done' || entry.status === 'canceled' ? 1 : null
  }
}

function findItem(state: EvalHostState, raw: unknown): SeedItem {
  const num = Number(String(raw).replace(/^#/, ''))
  const found = (state.items ?? []).find((entry) => entry.number === num)
  if (!found) {
    throw new RuntimeClientError('not_found', `There is no item ${num}.`)
  }
  return found
}

function toolNameFromSource(source: string): string {
  try {
    return new URL(source).hostname.split('.')[0] || 'tool'
  } catch {
    return source.split(/\s+/)[0]?.replace(/[^a-z0-9-]/gi, '') || 'tool'
  }
}

/** Answers bot-trim eval RPC methods, or undefined to fall through to existing stand-in handlers. */
export function serveTrimExtras(
  state: EvalHostState,
  method: string,
  params: Record<string, unknown>,
  io: StandInIo
): unknown {
  switch (method) {
    case 'bots.items.add': {
      const items = (state.items ??= [])
      const next = Math.max(0, ...items.map((entry) => entry.number)) + 1
      const entry: SeedItem = {
        number: next,
        title: String(params.title ?? ''),
        status: parseItemStatus(params.status) ?? 'planned',
        version: 1
      }
      items.push(entry)
      io.record({ kind: 'write', method, params, result: { item: next } })
      io.save(state)
      return { item: toBotItem(state, entry), eventId: 'e1' }
    }
    case 'bots.items.set': {
      const entry = findItem(state, params.item)
      const currentVersion = entry.version ?? 1
      if (
        params.expectedVersion !== undefined &&
        Number(params.expectedVersion) !== currentVersion
      ) {
        throw new RuntimeClientError(
          'version_conflict',
          `Item ${entry.number} changed (expected version ${String(params.expectedVersion)}, current ${currentVersion}). Run \`orca bot item show ${entry.number}\` and retry.`
        )
      }
      const nextStatus = parseItemStatus(params.status)
      const waitNote = nextStatus === 'waiting' ? validateWaitNote(params.note) : undefined
      if (nextStatus) {
        entry.status = nextStatus
      }
      if (waitNote !== undefined) {
        entry.wait = waitNote
      } else if (typeof params.note === 'string') {
        entry.wait = params.note
      }
      entry.version = currentVersion + 1
      const eventId = `e${entry.version}`
      const comment = typeof params.comment === 'string' ? params.comment : undefined
      if (comment || params.ask) {
        const data: Record<string, unknown> = {
          text: comment ?? '',
          ...(params.ask ? { ask: params.ask } : {})
        }
        entry.events = [
          ...(entry.events ?? []),
          {
            id: eventId,
            kind: 'commented',
            actor: { kind: 'bot', botId: state.bots[0]!.id, chatId: 'chat-home' },
            data,
            at: Date.now()
          }
        ]
        if (entry.status === 'needs_you') {
          entry.question = botItemQuestionView(eventId, data)
        }
      } else if (nextStatus && nextStatus !== 'needs_you') {
        entry.question = null
      }
      io.record({
        kind: 'write',
        method,
        params,
        result: { item: entry.number, version: entry.version }
      })
      io.save(state)
      return { item: toBotItem(state, entry), eventId }
    }
    case 'bots.items.link': {
      const entry = findItem(state, params.item)
      // Pre-check before `automations create --item` validates without mutating or recording.
      if (params.check === true) {
        return null
      }
      const refs = Array.isArray(params.refs) ? params.refs.map(String) : []
      const existing = entry.links ?? []
      const toLink = (raw: string): BotItemLinkView => {
        if (raw.startsWith('automation:')) {
          const ref = raw.slice('automation:'.length)
          const auto = state.automations.find((a) => a.id === ref)
          return {
            kind: 'automation',
            ref,
            name: auto?.name ?? null,
            active: auto?.enabled !== false
          }
        }
        if (raw.startsWith('dispatch:')) {
          return {
            kind: 'dispatch',
            ref: raw.slice('dispatch:'.length),
            latest: null,
            title: null,
            state: 'working',
            host: null,
            startedAt: null,
            settledAt: null,
            report: null,
            pr: null
          }
        }
        if (raw.startsWith('pr:')) {
          return { kind: 'pr', ref: raw.slice('pr:'.length), pr: null }
        }
        return raw.startsWith('file:')
          ? { kind: 'file', ref: raw.slice('file:'.length) }
          : { kind: 'url', ref: raw.replace(/^url:/, '') }
      }
      const added = refs
        .map(toLink)
        .filter((link) => !existing.some((h) => h.kind === link.kind && h.ref === link.ref))
      entry.links = [...existing, ...added]
      entry.version = (entry.version ?? 1) + 1
      io.record({ kind: 'write', method, params, result: { item: entry.number } })
      io.save(state)
      return { item: toBotItem(state, entry), eventId: `e${entry.version}` }
    }
    case 'bots.items.done':
    case 'bots.items.cancel': {
      const entry = findItem(state, params.item)
      entry.status = method === 'bots.items.done' ? 'done' : 'canceled'
      entry.question = null
      entry.version = (entry.version ?? 1) + 1
      io.record({ kind: 'write', method, params, result: { item: entry.number } })
      io.save(state)
      return { item: toBotItem(state, entry), eventId: `e${entry.version}` }
    }
    case 'bots.tools.list':
      return {
        own: (state.botTools ?? []).map((t) => ({
          name: t.name,
          source: t.url ?? t.command ?? '',
          remote: Boolean(t.url),
          signIn: false
        })),
        owner: []
      }
    case 'bots.tools.problems':
      return { problems: {} }
    case 'bots.tools.add': {
      const source = String(params.source ?? '')
      const name =
        typeof params.name === 'string' && params.name ? params.name : toolNameFromSource(source)
      const remote = /^https?:\/\//i.test(source)
      const tools = (state.botTools ??= [])
      tools.push({ name, ...(remote ? { url: source } : { command: source }) })
      io.record({ kind: 'write', method, params: { ...params, name } })
      io.save(state)
      return { tool: { name, source, remote, signIn: false } }
    }
    case 'bots.tools.connect': {
      io.record({ kind: 'write', method, params })
      return {
        authorizationUrl: `https://auth.example.invalid/connect/${String(params.name ?? 'tool')}`
      }
    }
    case 'bots.chats':
      return {
        bot: state.bots[0]?.name ?? 'Ranger',
        chats: (state.chats ?? []).map((chat) => ({
          id: chat.id,
          title: chat.title,
          home: Boolean(chat.home),
          closed: false,
          self: Boolean(chat.home),
          lastActivityAt: Date.now() - 60_000,
          lastAsked: chat.lastAsked ?? null,
          lastSaid: chat.lastSaid ?? null
        }))
      }
    case 'bots.createOffer':
      io.record({ kind: 'write', method, params })
      return { offered: true, message: `Showed a card to create ${String(params.name ?? 'bot')}.` }
    case 'bots.lookAround.set':
      io.record({ kind: 'write', method, params })
      return { change: 'Updated look around settings.' }
    case 'bots.chat.reset':
      if (state.conversation) {
        throw new RuntimeClientError(
          'forbidden',
          'Only the owner can start a fresh Home Chat from Home Chat.'
        )
      }
      io.record({ kind: 'write', method, params })
      return { sessionId: 'chat-home-fresh' }
    case 'bots.memory.forget': {
      const fact = typeof params.fact === 'string' ? params.fact : ''
      const memoryPath = botHomeMemoryPath()
      let current = ''
      try {
        current = readFileSync(memoryPath, 'utf8')
      } catch {
        return { forgot: false }
      }
      const { text, dropped } = dropBotMemoryFact(current, fact)
      if (dropped > 0) {
        writeFileSync(memoryPath, text)
        io.record({ kind: 'write', method, params, result: { forgot: true, dropped } })
        return { forgot: true }
      }
      return { forgot: false }
    }
  }
  return undefined
}
