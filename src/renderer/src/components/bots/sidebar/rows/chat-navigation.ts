import type { Bot } from '#shared/bot-types'
import type {
  BotChatTreeChat as Chat,
  BotChatTreeWorker as Worker
} from '#shared/bots/chat-tree/bot-chat-tree'
export const order = ['needsYou', 'running', 'failed', 'completed', 'unread'] as const
export type State = (typeof order)[number]
export type Thread = {
  bot: Bot
  chat: Chat
  status?: State
  workers: Session[]
  children: Thread[]
  parent?: string
  direct?: State
  excluded?: boolean
  page?: { loading: boolean; failed: boolean; count: number; next: () => void }
  more?: Thread['page']
  readIssue?: { retry?: () => void }
  incomplete?: boolean
  retryPage?: () => void
}
export type Session = { worker: Worker; titles: string[]; status?: State }

export function groupSessions(
  chat: Chat,
  unread: (worker: Worker) => boolean,
  owned: (worker: Worker) => boolean = () => true
): Session[] {
  const groups = new Map<string, Session>()
  const seen = new Set<string>()
  for (const w of [...chat.running, ...chat.finished]) {
    const id = w.dispatchId ?? w.key
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    const session = !w.run && (w.chatSessionId || w.paneKey)
    const key = session
      ? JSON.stringify([w.hostId, w.chatSessionId ? 'chat' : 'pane', session])
      : w.key
    const group = groups.get(key)
    if (group) {
      group.titles.push(w.title)
      if (owned(group.worker) || !owned(w)) {
        continue
      }
    }
    const status: State | undefined = !owned(w)
      ? undefined
      : w.state === 'needs-you'
        ? 'needsYou'
        : !w.idle && (w.state === 'running' || w.state === 'asking-bot')
          ? 'running'
          : w.state === 'failed'
            ? 'failed'
            : w.state === 'done' && unread(w)
              ? w.completedSuccessfully
                ? 'completed'
                : 'unread'
              : undefined
    groups.set(key, { worker: w, titles: group?.titles ?? [w.title], status })
  }
  return [...groups.values()]
}

function firstStatus(states: (State | undefined)[]): State | undefined {
  return order.find((s) => states.includes(s))
}

export function ownState(
  chat: Chat,
  needsYou: boolean,
  workers: Session[],
  result: State | undefined,
  unread: (worker: Worker) => boolean,
  skipChat = false
): State | undefined {
  return firstStatus([
    skipChat
      ? undefined
      : needsYou || chat.live === 'needs-you'
        ? 'needsYou'
        : chat.live === 'replying'
          ? 'running'
          : chat.unread
            ? (result ?? 'unread')
            : chat.unseen
              ? 'unread'
              : undefined,
    ...workers.map(({ worker, status }) =>
      status === 'failed' && !unread(worker) ? undefined : status
    )
  ])
}

export function isFront(chat: Chat, front?: string | null) {
  return !!front && (chat.chatId === front || chat.liveSessionId === front)
}

export type Link = { from: string; to: string; at: number }
function inheritReadState(n: Thread) {
  const children = n.children
  n.readIssue =
    [n, ...children].find((c) => c.readIssue?.retry)?.readIssue ??
    n.readIssue ??
    children.find((c) => c.readIssue)?.readIssue
  n.incomplete = n.incomplete || !!n.page || !!n.readIssue || children.some((c) => c.incomplete)
  n.retryPage ??=
    n.page?.failed && !n.page.loading ? n.page.next : children.find((c) => c.retryPage)?.retryPage
  n.more = n.page ?? children.find((c) => c.more)?.more
}

export function buildThreads(entries: Thread[], links: Link[]) {
  const nodes = new Map<string, Thread>()
  for (const entry of entries) {
    if (entry.chat.chatId && !entry.chat.closed) {
      nodes.set(entry.chat.chatId, { ...entry, children: [] })
    }
  }
  const sources = new Map<string, Set<string>>()
  for (const { from, to, at } of links) {
    const parent = nodes.get(from)
    const child = nodes.get(to)
    if (
      !parent ||
      !child ||
      parent.excluded ||
      child.excluded ||
      parent === child ||
      child.bot.hostId !== parent.bot.hostId
    ) {
      continue
    }
    if (
      [parent, child].some(
        (n) => n.chat.origin === 'home' && n.bot.chatStartedAt && !(at >= n.bot.chatStartedAt)
      )
    ) {
      continue
    }
    if (child.chat.origin !== 'side' && child.chat.origin !== 'home') {
      continue
    }
    if (child.bot.id === parent.bot.id && child.chat.origin === 'home') {
      continue
    }
    const set = sources.get(to) ?? new Set<string>()
    set.add(from)
    sources.set(to, set)
  }
  for (const [id, parents] of sources) {
    if (parents.size !== 1) {
      continue
    }
    const [from] = parents
    const parent = nodes.get(from)
    const child = nodes.get(id)
    if (!parent || !child) {
      continue
    }
    const seen = new Set([id])
    let up: string | undefined = from
    while (up && !seen.has(up)) {
      seen.add(up)
      const next: Set<string> | undefined = sources.get(up)
      up = next?.size === 1 ? [...next][0] : undefined
    }
    if (up) {
      continue
    }
    parent.children.push(child)
    child.parent = from
  }
  // A handoff remains reachable in its own bot as well as from the sender.
  const roots = [...nodes.values()].filter((n) => !n.parent)
  const queue = [...roots]
  for (const node of queue) {
    queue.push(...node.children)
  }
  for (const n of queue.toReversed()) {
    inheritReadState(n)
    // Count local chats separately. A remote handoff is represented by its local sender.
    n.direct = firstStatus([
      n.status,
      ...n.children.filter((c) => c.bot.id !== n.bot.id).map((c) => c.status)
    ])
    n.status = firstStatus([n.direct, ...n.children.map((c) => c.status)])
  }
  return nodes
}

// A not-yet-created Home has no session ID. Only its own bot can resolve that empty key.
export function withPendingHome(snapshot: Map<string, Thread>, home?: Thread) {
  if (!home) {
    return snapshot
  }
  const nodes = new Map(snapshot)
  nodes.set('', { ...home, direct: home.status, more: home.page })
  return nodes
}

export function destinations(nodes: Map<string, Thread>, botId: string) {
  const local = [...nodes.values()].filter((n) => n.bot.id === botId)
  return order.flatMap((state) => {
    const matches = local
      .filter((n) => n.direct === state)
      .sort((a, b) => b.chat.lastActiveAt - a.chat.lastActiveAt)
    return matches.length ? [{ state, count: matches.length, target: matches[0] }] : []
  })
}
