import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { canonical, identify, intent } from './recognize'
import { readBook, selectItem, type Item, type Book } from './memory'

export function ensureWork(data: Book, project: string, topic: string): Item {
  const previous = data.items.find((w) => w.project === project && w.goal === topic)
  if (previous) {
    return previous
  }
  const work: Item = {
    id: `auto:${JSON.stringify([project, topic])}`,
    project,
    goal: topic,
    stage: '',
    result: '',
    next: '',
    tasks: '',
    evidence: '',
    learning: false,
    choices: []
  }
  data.items.push(work)
  return work
}

const scopes = new Map<string, Map<symbol, string>>()
export function registerScope(session: string, name: string) {
  const active = scopes.get(session) ?? new Map()
  const key = Symbol()
  active.set(key, name)
  scopes.set(session, active)
  return () => {
    active.delete(key)
    if (!active.size) {
      scopes.delete(session)
    }
  }
}

// No quotes, names extracted from free text or instructions are forwarded to agents.
export function workContext(session: string, text: string) {
  const names = new Set(scopes.get(session)?.values())
  if (names.size !== 1) {
    return false
  }
  try {
    const data = readBook(localStorage.getItem([...names][0]!))
    if (data.paused) {
      return false
    }
    const { project, topic, ambiguous } = identify(
      text,
      data.items.flatMap((w) => (w.project ? [w.project] : []))
    )
    if (ambiguous || !project) {
      return null
    }
    const matches = data.items.filter((w) => w.project === project && (!topic || w.goal === topic))
    const work = matches.length === 1 ? matches[0] : null
    if (!work || !canonical(project, work.goal)) {
      return null
    }
    return [project, work.goal].join(' · ')
  } catch {
    return false
  }
}

const sensitive =
  /秘密|密钥|密码|凭据|身份证|私钥|不要记|勿记|token|secret|password|api[_ -]?key|bearer|https?:\/\/|[\w+-]+@[\w.-]+|[\w-]{32,}|\d{8,}/i
function excerpt(row: NativeChatMessage) {
  const body = row.blocks
    .flatMap((b) => (b.type === 'text' && !b.presentation && !b.providerFrame ? [b.text] : []))
    .join(' ')
    .split('【Persistant · 协作提示】')[0]!
    .trim()
  if (
    !body ||
    body.length > 1200 ||
    sensitive.test(body) ||
    /^(?:>|\/|────|\[Agent mail)|```/.test(body)
  ) {
    return ''
  }
  return body.replace(/\s+/g, ' ').slice(0, 180)
}

export function observe(
  data: Book,
  session: string,
  title: string,
  messages: readonly NativeChatMessage[],
  submissions: readonly AgentJournalSubmission[],
  working: boolean
) {
  let pointer = data.sessions.find((s) => s.id === session)
  let current = data.items.find((w) => w.id === pointer?.current)
  const known = () => data.items.flatMap((w) => (w.project ? [w.project] : []))
  const hint = identify(title, known())
  if (!current && hint.project) {
    const existing = data.items.filter((w) => w.project === hint.project)
    current = hint.topic
      ? existing.find((w) => w.goal === hint.topic)
      : existing.length === 1
        ? existing[0]
        : undefined
    if (current) {
      selectItem(data, session, current.id)
    }
  }
  const rows = messages.slice(-180)
  const blocked = new Set<string>()
  for (const s of submissions) {
    if (
      s.dispatchState === 'accepted' &&
      !s.notAnswered &&
      s.origin !== 'host' &&
      (!s.source || s.source.kind === 'user')
    ) {
      continue
    }
    blocked.add(agentJournalSubmissionKey(s.clientMessageId))
    if (s.providerItemId) {
      blocked.add(s.providerItemId)
    }
  }
  // Keep the manual selection when upgrading an existing book.
  if (pointer && !pointer.seen && current && !current.id.startsWith('auto:')) {
    const last = rows.findLast((row) => row.role === 'user')
    pointer.seen = last?.id ?? ''
    pointer.seenAt = last?.timestamp ?? 0
    return
  }
  const cursor = rows.findIndex((m) => m.id === pointer?.seen)
  let latest: Item | undefined
  for (const [i, row] of rows.entries()) {
    if (row.role === 'user') {
      latest = undefined
    }
    if (
      row.agentId ||
      row.from ||
      row.asker ||
      row.command ||
      row.notAnswered ||
      row.unreadSteer ||
      row.shortened ||
      blocked.has(row.id)
    ) {
      continue
    }
    if (row.role === 'assistant' && latest?.observed && (!working || row.completedAt)) {
      const report = excerpt(row)
      if (report && /已完成|通过|失败|已修复|阻塞|已提交|待确认|尚未|下一步/.test(report)) {
        latest.observed.progress = report
      }
    }
    if (row.role !== 'user' || i < cursor) {
      continue
    }
    latest = undefined
    if (row.id === pointer?.seen) {
      if (current?.observed?.session === session && current.observed.row === row.id) {
        latest = current
      }
      continue
    }
    const at = row.timestamp
    if (!at || (cursor === -1 && pointer?.seenAt && at <= pointer.seenAt)) {
      continue
    }
    const body = excerpt(row)
    if (!body) {
      continue
    }
    const info = identify(body, known())
    if (info.ambiguous) {
      continue
    }
    const project = info.project ?? current?.project ?? hint.project
    if (!project) {
      continue
    }
    const goal =
      info.topic ?? (current?.project === project ? current.goal : undefined) ?? '项目推进'
    if (
      data.items.length >= 200 &&
      !data.items.some((w) => w.project === project && w.goal === goal)
    ) {
      continue
    }
    current = ensureWork(data, project, goal)
    selectItem(data, session, current.id)
    pointer = data.sessions.find((s) => s.id === session)!
    pointer.seen = row.id
    pointer.seenAt = at
    if (current.observed && current.observed.at > at) {
      continue
    }
    const mode = intent(body)
    current.observed = {
      at,
      row: row.id,
      session,
      stage: mode === 'discuss' ? '讨论' : mode === 'request' ? '已提出执行请求' : '交流',
      progress: current.observed?.progress ?? ''
    }
    latest = current
    const prior = data.notes.filter((n) => n.owner === current?.id && n.id.startsWith('auto:'))
    if (
      body.length < 6 ||
      !/请记住|记一下|记住|我喜欢|我习惯|我希望|我要求|我偏好|优先|决定|确定采用|达成一致|必须|不允许|禁止|保持|仅限|只改|不要|目标|下一步|接下来|以后|始终|默认/.test(
        body
      ) ||
      /[?？]/.test(body) ||
      data.notes.some((n) => n.id === `auto:${JSON.stringify([session, row.id])}`) ||
      prior.some((n) => n.history[0]?.body === body) ||
      prior.length >= 24 ||
      data.notes.length >= 600
    ) {
      continue
    }
    data.notes.push({
      id: `auto:${JSON.stringify([session, row.id])}`,
      scope: 'item',
      owner: current.id,
      withdrawn: false,
      history: [{ at, session, source: `用户消息 · ${row.id}`, body }]
    })
  }
}
