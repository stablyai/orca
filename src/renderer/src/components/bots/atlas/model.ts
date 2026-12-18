import type { BotChatTreeChat } from '../../../../../shared/bots/bot-chat-tree'

export type Folder = { id: string; name: string; parent: string | null }
export type Layout = {
  enabled: boolean
  folders: Folder[]
  assignments: Record<string, string>
  pinned: string[]
  folded: string[]
}
export const empty: Layout = {
  enabled: false,
  folders: [],
  assignments: {},
  pinned: [],
  folded: []
}
export const inbox: Folder = { id: 'inbox', name: '未分组', parent: null }
export const storageKey = 'orca.bot-atlas.v1'

export function restore(raw: string | null): Layout {
  try {
    const data: Layout = JSON.parse(raw ?? 'null')
    const roots = new Set(data.folders.filter((f) => f.parent === null).map((f) => f.id))
    if (
      typeof data.enabled !== 'boolean' ||
      !data.folders.every(
        (f) =>
          typeof f.name === 'string' &&
          typeof f.id === 'string' &&
          f.id.startsWith('folder:') &&
          (!f.parent || roots.has(f.parent))
      ) ||
      new Set(data.folders.map((f) => f.id)).size !== data.folders.length ||
      ![data.folded, data.pinned].every(
        (list) => Array.isArray(list) && list.every((k) => typeof k === 'string')
      ) ||
      !Object.values(data.assignments).every((k) => typeof k === 'string')
    ) {
      return empty
    }
    return data
  } catch {
    return empty
  }
}

export function toggle(keys: string[], key: string) {
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]
}

export function removeFolder(layout: Layout, id: string): Layout {
  const keep = (key: string) =>
    key !== id && !layout.folders.some((f) => f.parent === id && f.id === key)
  return {
    ...layout,
    folders: layout.folders.filter((f) => keep(f.id)),
    assignments: Object.fromEntries(
      Object.entries(layout.assignments).filter(([, value]) => keep(value))
    ),
    folded: layout.folded.filter(keep),
    pinned: layout.pinned.filter(keep)
  }
}

export function ownerKey(
  host: string,
  bot: string,
  share?: { accountId?: string; shareId: string } | null
) {
  return JSON.stringify(
    share ? ['share', share.accountId ?? host, share.shareId, bot] : ['host', host, bot]
  )
}

export type Notice = { chatId: string; home: boolean; at: number; kind: 'ask' | 'done' | 'update' }
type Signal = Pick<
  BotChatTreeChat,
  | 'chatId'
  | 'origin'
  | 'closed'
  | 'live'
  | 'turnDone'
  | 'unread'
  | 'lastActiveAt'
  | 'person'
  | 'homeOf'
  | 'tab'
  | 'run'
>
export type History = Record<string, number>

// A baseline per conversation, not a wall-clock comparison between different hosts.
// Never persist chat content or the live list of notices.
export function observe(
  chats: readonly Signal[],
  history: History,
  initial: boolean,
  viewer?: string
) {
  const next = { ...history }
  const notices = new Map<string, Notice>()
  for (const c of chats) {
    if (
      c.closed ||
      (c.person && c.person.accountId !== viewer) ||
      c.homeOf ||
      c.run ||
      c.origin === 'automation'
    ) {
      continue
    }
    const key = JSON.stringify([c.chatId])
    const turn = c.turnDone?.at ?? 0
    // Older hosts sometimes supply only an unread bit. Suppress an imported
    // bit until it resets, then report only a new idle update, never a delivery.
    const bit = JSON.stringify([c.chatId, 'legacy'])
    if (!turn) {
      next[bit] = c.unread ? (history[bit] ?? (initial ? 1 : 0)) : 0
    }
    const baseline = history[key] ?? (initial ? turn : 0)
    next[key] = Math.max(baseline, c.unread === false ? turn : 0)
    if (c.origin !== 'home' && c.tab === false) {
      continue
    }
    const kind =
      c.live === 'needs-you'
        ? 'ask'
        : c.live !== 'idle'
          ? null
          : turn > next[key]
            ? c.unread === true
              ? 'done'
              : 'update'
            : !turn && c.unread && next[bit] === 0
              ? 'update'
              : null
    if (!kind || notices.get(c.chatId)?.kind === 'ask') {
      continue
    }
    notices.set(c.chatId, {
      chatId: c.chatId,
      home: c.origin === 'home',
      kind,
      at: kind === 'done' ? turn : c.lastActiveAt
    })
  }
  return { history: next, notices: [...notices.values()] }
}

export type Header = { kind: 'atlas'; id: string; folder: Folder; members: string[] }
export function groupRows<T extends { id: string }>(
  layout: Layout,
  entries: readonly T[],
  owner: (entry: T) => string
) {
  const rows: (T | Header)[] = []
  const seen = new Set<string>()
  const byFolder = new Map<string, T[]>()
  const valid = new Set(layout.folders.map((f) => f.id))
  for (const entry of entries) {
    const key = owner(entry)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const assigned = layout.assignments[key]
    const folder = valid.has(assigned) ? assigned : inbox.id
    const bucket = byFolder.get(folder) ?? []
    bucket.push(entry)
    byFolder.set(folder, bucket)
  }
  const rank = (key: string) => Number(!layout.pinned.includes(key))
  const ordered = layout.folders.toSorted((a, b) => rank(a.id) - rank(b.id))
  function append(folder: Folder, visible: boolean): string[] {
    const items = byFolder.get(folder.id) ?? []
    const members = items.map(owner)
    const expanded = visible && !layout.folded.includes(folder.id)
    if (visible) {
      rows.push({ kind: 'atlas', id: folder.id, folder, members })
    }
    if (expanded) {
      rows.push(...items.toSorted((a, b) => rank(owner(a)) - rank(owner(b))))
    }
    for (const child of ordered.filter((f) => f.parent === folder.id)) {
      members.push(...append(child, expanded))
    }
    return members
  }
  for (const root of [...ordered.filter((f) => !f.parent), inbox]) {
    append(root, true)
  }
  return rows
}
