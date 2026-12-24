import type {
  NormalizedStatusCategory,
  NormalizedTaskItem,
  TaskPreviewLink,
  TaskSortColumn,
  TaskSortDirection,
  TaskStatusChip,
  TaskStatusGroup,
  TaskViewTab
} from './types'

const CATEGORY_ORDER: Record<NormalizedStatusCategory, number> = {
  todo: 0,
  in_progress: 1,
  in_review: 2,
  other: 3,
  done: 4,
  cancelled: 5
}

export function normalizeStatusCategory(
  bucket: string | null | undefined,
  statusLabel: string | null | undefined
): NormalizedStatusCategory {
  const s = (statusLabel ?? '').trim().toLowerCase()
  if (s) {
    if (/(cancel|wont|won't|archived|duplicate)/.test(s)) {
      return 'cancelled'
    }
    if (/(review|to test|qa|to be deployed|test in production|staging|verify)/.test(s)) {
      return 'in_review'
    }
    if (/(^done$|deployed|shipped|closed|completed|merged|resolved)/.test(s)) {
      return 'done'
    }
    if (/(not started|todo|to do|backlog|open|queued|triage|new)/.test(s)) {
      return 'todo'
    }
    if (/(in progress|doing|working|active|started|building)/.test(s)) {
      return 'in_progress'
    }
  }
  if (bucket === 'todo') {
    return 'todo'
  }
  if (bucket === 'in_progress') {
    return 'in_progress'
  }
  if (bucket === 'done') {
    return 'done'
  }
  return 'other'
}

export function priorityRank(priority: string | null | undefined): number {
  const p = (priority ?? '').trim().toLowerCase()
  if (!p) {
    return 0
  }
  if (/(urgent|critical|blocker|p0|highest)/.test(p)) {
    return 4
  }
  if (/(high|p1|important)/.test(p)) {
    return 3
  }
  if (/(medium|normal|p2|moderate)/.test(p)) {
    return 2
  }
  if (/(low|p3|minor|trivial)/.test(p)) {
    return 1
  }
  return 0
}

export function isOpenCategory(category: NormalizedStatusCategory): boolean {
  return category !== 'done' && category !== 'cancelled'
}

export function matchesMine(item: NormalizedTaskItem, currentUser: string | null): boolean {
  if (!isOpenCategory(item.category)) {
    return false
  }
  if (item.mine) {
    return true
  }
  if (currentUser && currentUser.trim()) {
    const needle = currentUser.trim().toLowerCase()
    return item.assignees.some((a) => a.toLowerCase().includes(needle))
  }
  return item.assignees.length > 0
}

export function matchesSprint(item: NormalizedTaskItem, hasExplicitSprint: boolean): boolean {
  if (hasExplicitSprint) {
    return Boolean(item.inSprint)
  }
  return item.category === 'in_progress' || item.category === 'in_review'
}

export function filterByViewTab(
  items: readonly NormalizedTaskItem[],
  tab: TaskViewTab,
  currentUser: string | null = null
): NormalizedTaskItem[] {
  if (tab === 'all') {
    return [...items]
  }
  if (tab === 'open') {
    return items.filter((item) => isOpenCategory(item.category))
  }
  if (tab === 'mine') {
    return items.filter((item) => matchesMine(item, currentUser))
  }
  const hasExplicitSprint = items.some((item) => item.inSprint !== undefined)
  return items.filter((item) => matchesSprint(item, hasExplicitSprint))
}

export function computeTabCounts(
  items: readonly NormalizedTaskItem[],
  currentUser: string | null = null
): Record<TaskViewTab, number> {
  const hasExplicitSprint = items.some((item) => item.inSprint !== undefined)
  let mine = 0
  let sprint = 0
  let open = 0
  for (const item of items) {
    if (isOpenCategory(item.category)) {
      open++
    }
    if (matchesMine(item, currentUser)) {
      mine++
    }
    if (matchesSprint(item, hasExplicitSprint)) {
      sprint++
    }
  }
  return { mine, sprint, open, all: items.length }
}

export function computeStatusChips(
  items: readonly NormalizedTaskItem[],
  allLabel: string
): TaskStatusChip[] {
  const byStatus = new Map<string, { category: NormalizedStatusCategory; count: number }>()
  for (const item of items) {
    const label = item.status?.trim() || 'No status'
    const existing = byStatus.get(label)
    if (existing) {
      existing.count++
    } else {
      byStatus.set(label, { category: item.category, count: 1 })
    }
  }
  const sorted = Array.from(byStatus.entries()).sort((a, b) => {
    const catDiff = CATEGORY_ORDER[a[1].category] - CATEGORY_ORDER[b[1].category]
    if (catDiff !== 0) {
      return catDiff
    }
    if (b[1].count !== a[1].count) {
      return b[1].count - a[1].count
    }
    return a[0].localeCompare(b[0])
  })
  return [
    { key: '__all__', label: allLabel, category: 'all', count: items.length },
    ...sorted.map(([label, meta]) => ({
      key: label,
      label,
      category: meta.category,
      count: meta.count
    }))
  ]
}

export function sortTasks(
  items: readonly NormalizedTaskItem[],
  column: TaskSortColumn,
  direction: TaskSortDirection
): NormalizedTaskItem[] {
  const factor = direction === 'asc' ? 1 : -1
  return [...items].sort((a, b) => {
    let cmp = 0
    if (column === 'edited') {
      const ta = a.editedAt ? Date.parse(a.editedAt) || 0 : 0
      const tb = b.editedAt ? Date.parse(b.editedAt) || 0 : 0
      cmp = ta - tb
    } else if (column === 'priority') {
      cmp = priorityRank(a.priority) - priorityRank(b.priority)
    } else if (column === 'assignee') {
      cmp = (a.assignees[0] ?? '').localeCompare(b.assignees[0] ?? '')
    } else {
      cmp = a.title.localeCompare(b.title)
    }
    if (cmp !== 0) {
      return cmp * factor
    }
    return a.title.localeCompare(b.title)
  })
}

export function groupTasksByStatus(items: readonly NormalizedTaskItem[]): TaskStatusGroup[] {
  const map = new Map<string, TaskStatusGroup>()
  for (const item of items) {
    const label = item.status?.trim() || 'No status'
    const existing = map.get(label)
    if (existing) {
      existing.items.push(item)
    } else {
      map.set(label, { status: label, category: item.category, items: [item] })
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    const catDiff = CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
    if (catDiff !== 0) {
      return catDiff
    }
    return a.status.localeCompare(b.status)
  })
}

export function extractRelatedLinks(markdown: string): TaskPreviewLink[] {
  if (!markdown) {
    return []
  }
  const seen = new Set<string>()
  const links: TaskPreviewLink[] = []
  const re = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(markdown)) !== null) {
    const label = match[1].trim()
    const url = match[2].trim()
    if (!seen.has(url)) {
      seen.add(url)
      links.push({ label: label || url, url })
    }
    if (links.length >= 12) {
      break
    }
  }
  return links
}

export function formatCompactRelativeTime(iso: string | null, nowMs: number = Date.now()): string {
  if (!iso) {
    return '—'
  }
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) {
    return '—'
  }
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 60) {
    return 'now'
  }
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) {
    return `${mins}m`
  }
  const hours = Math.floor(mins / 60)
  if (hours < 24) {
    return `${hours}h`
  }
  const days = Math.floor(hours / 24)
  if (days < 30) {
    return `${days}d`
  }
  const months = Math.floor(days / 30)
  if (months < 12) {
    return `${months}mo`
  }
  return `${Math.floor(months / 12)}y`
}
