import {
  clampGitGraphColumnWidth,
  clampGitGraphDetailsWidth,
  GIT_GRAPH_DEFAULT_LAYOUT,
  type GitGraphLayout
} from './git-graph-columns'

export const GIT_GRAPH_LAYOUT_STORAGE_KEY = 'orca.git-graph.layout.v3'
const GIT_GRAPH_PERSISTED_GRAPH_MAX_WIDTH = 1200
const GIT_GRAPH_PERSISTED_MESSAGE_MAX_WIDTH = 4096

type PersistedGitGraphLayout = {
  refs?: number
  graph?: number
  message?: number | null
  author?: number
  date?: number
  details?: number
}

function parsePersistedGitGraphLayout(raw: unknown): PersistedGitGraphLayout | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const parsed: PersistedGitGraphLayout = {}
  for (const entry of Object.entries(raw)) {
    const key = entry[0]
    const value: unknown = entry[1]
    if (key === 'message' && value === null) {
      parsed.message = null
      continue
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      continue
    }
    switch (key) {
      case 'refs':
      case 'graph':
      case 'message':
      case 'author':
      case 'date':
      case 'details':
        parsed[key] = value
        break
    }
  }
  return parsed
}

export function sanitizeGitGraphLayout(raw: unknown): GitGraphLayout {
  const parsed = parsePersistedGitGraphLayout(raw)
  if (!parsed) {
    return { ...GIT_GRAPH_DEFAULT_LAYOUT }
  }
  return {
    refs:
      parsed.refs !== undefined
        ? clampGitGraphColumnWidth('refs', parsed.refs)
        : GIT_GRAPH_DEFAULT_LAYOUT.refs,
    graph:
      parsed.graph !== undefined
        ? Math.min(
            GIT_GRAPH_PERSISTED_GRAPH_MAX_WIDTH,
            clampGitGraphColumnWidth('graph', parsed.graph, GIT_GRAPH_PERSISTED_GRAPH_MAX_WIDTH)
          )
        : GIT_GRAPH_DEFAULT_LAYOUT.graph,
    message:
      typeof parsed.message === 'number'
        ? clampGitGraphColumnWidth(
            'message',
            parsed.message,
            undefined,
            Math.min(GIT_GRAPH_PERSISTED_MESSAGE_MAX_WIDTH, parsed.message)
          )
        : null,
    author:
      parsed.author !== undefined
        ? clampGitGraphColumnWidth('author', parsed.author)
        : GIT_GRAPH_DEFAULT_LAYOUT.author,
    date:
      parsed.date !== undefined
        ? clampGitGraphColumnWidth('date', parsed.date)
        : GIT_GRAPH_DEFAULT_LAYOUT.date,
    details:
      parsed.details !== undefined
        ? clampGitGraphDetailsWidth(parsed.details)
        : GIT_GRAPH_DEFAULT_LAYOUT.details
  }
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function readGitGraphLayout(): GitGraphLayout {
  const target = getStorage()
  if (!target) {
    return { ...GIT_GRAPH_DEFAULT_LAYOUT }
  }
  try {
    const raw = target.getItem(GIT_GRAPH_LAYOUT_STORAGE_KEY)
    if (!raw) {
      return { ...GIT_GRAPH_DEFAULT_LAYOUT }
    }
    return sanitizeGitGraphLayout(JSON.parse(raw))
  } catch {
    return { ...GIT_GRAPH_DEFAULT_LAYOUT }
  }
}

export function writeGitGraphLayout(layout: GitGraphLayout): void {
  const target = getStorage()
  if (!target) {
    return
  }
  try {
    target.setItem(GIT_GRAPH_LAYOUT_STORAGE_KEY, JSON.stringify(sanitizeGitGraphLayout(layout)))
  } catch {
    // Storage failures must not prevent interacting with the Git Graph.
  }
}
