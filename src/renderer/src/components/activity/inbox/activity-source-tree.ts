import { uiCollator, uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { activitySourceKindOf } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ActivitySourceKeys } from './activity-source-keys'
import { activitySourceLevel, type ActivitySourceLevel } from './activity-source-filter'

export type ActivitySourceRow = ActivitySourceKeys & { name?: string; at?: number }

export type ActivitySourceNode = {
  key: string
  /** The hidden keys this row shows again; more than its own only on the "no longer in Orca" row. */
  keys: readonly string[]
  label: string
  count: number
  bot: ActivitySourceKeys['bot']
  level: ActivitySourceLevel
  startedAt: number
  children: ActivitySourceNode[]
}

export type ActivitySourceNaming = {
  label: (key: string) => string | null
  unknown: string
}

const GONE_SOURCES_KEY = 'gone:'
const LABEL_ORDER: Intl.CollatorOptions = {}
const START_FORMAT: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
}

const byLabel = (a: { label: string }, b: { label: string }): number =>
  uiCollator(LABEL_ORDER).compare(a.label, b.label)

/** Sessions of one name get their start. */
export function withSessionStarts<Node extends { label: string; startedAt: number }>(
  nodes: readonly Node[],
  isSession: (node: Node) => boolean
): Node[] {
  const uses = new Map<string, number>()
  for (const node of nodes) {
    uses.set(node.label, (uses.get(node.label) ?? 0) + 1)
  }
  return nodes.map((node) =>
    isSession(node) && (uses.get(node.label) ?? 0) > 1 && node.startedAt < Infinity
      ? {
          ...node,
          label: `${node.label} · ${uiDateTimeFormat(START_FORMAT).format(node.startedAt)}`
        }
      : node
  )
}

/** Siblings by name, so rows hold still while the list reorders. */
function arranged<Node extends Pick<ActivitySourceNode, 'label' | 'level' | 'startedAt'>>(
  nodes: readonly Node[]
): Node[] {
  return withSessionStarts(nodes, (node) => node.level === 'session').sort(byLabel)
}

type Building = Omit<ActivitySourceNode, 'children'> & { children: Map<string, Building> }

export function activitySourceTree(
  rows: readonly ActivitySourceRow[],
  hiddenRows: readonly ActivitySourceRow[],
  hidden: ReadonlySet<string>,
  naming: ActivitySourceNaming
): ActivitySourceNode[] {
  const roots = new Map<string, Building>()
  const known = new Set<string>()
  const add = (row: ActivitySourceRow, step: number): void => {
    let siblings = roots
    row.path.forEach((key, index) => {
      let node = siblings.get(key)
      if (!node) {
        node = {
          key,
          keys: [key],
          label: (index === row.path.length - 1 && row.name) || naming.label(key) || naming.unknown,
          count: 0,
          bot: row.bot,
          level: activitySourceLevel(row.path, index),
          startedAt: Infinity,
          children: new Map()
        }
        siblings.set(key, node)
        known.add(key)
      }
      node.count += step
      node.startedAt = Math.min(node.startedAt, row.at ?? Infinity)
      siblings = node.children
    })
  }
  rows.forEach((row) => add(row, 1))
  hiddenRows.forEach((row) => add(row, 0))
  const gone: string[] = []
  for (const key of hidden) {
    if (!known.has(key)) {
      const label = activitySourceKindOf(key) === 'session' ? null : naming.label(key)
      if (label) {
        add({ path: [key], bot: null, name: label }, 0)
      } else {
        gone.push(key)
      }
    }
  }
  const kept = (node: Building): ActivitySourceNode[] => {
    const children = arranged(Array.from(node.children.values()).flatMap(kept))
    return node.level === 'group' && !hidden.has(node.key) ? children : [{ ...node, children }]
  }
  const tree = arranged(Array.from(roots.values()).flatMap(kept))
  return gone.length > 0
    ? [
        ...tree,
        {
          key: GONE_SOURCES_KEY,
          keys: gone,
          label: naming.unknown,
          count: 0,
          bot: null,
          level: 'project',
          startedAt: Infinity,
          children: []
        }
      ]
    : tree
}
