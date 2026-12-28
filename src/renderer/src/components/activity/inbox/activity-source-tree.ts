// The Show menu's tree and the chips of Activity's sources, down to the chosen level.
import {
  ACTIVITY_SOURCE_LEVELS,
  type ActivitySourceLevel
} from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ActivitySourceKeys } from './activity-source-keys'
import { activityChipKey, activitySourceRank } from './activity-source-filter'

/** A row's source; `name` and `at` name its session, the path's last key. */
export type ActivitySourceRow = ActivitySourceKeys & { name?: string; at?: number }

export type ActivitySourceNode = {
  key: string
  label: string
  count: number
  bot: ActivitySourceKeys['bot']
  rank: number
  /** A session's earliest row, to tell sessions of one name apart. */
  startedAt: number
  children: ActivitySourceNode[]
}

type Building = Omit<ActivitySourceNode, 'children'> & { children: Map<string, Building> }

export type ActivitySourceNaming = {
  label: (key: string) => string
  startLabel: (at: number) => string
}

/** Siblings by name, so rows hold still while the list reorders; sessions of one name get their start. */
function arranged(
  nodes: readonly ActivitySourceNode[],
  { startLabel }: ActivitySourceNaming
): ActivitySourceNode[] {
  const uses = new Map<string, number>()
  for (const node of nodes) {
    uses.set(node.label, (uses.get(node.label) ?? 0) + 1)
  }
  return nodes
    .map((node) =>
      node.rank === 3 && (uses.get(node.label) ?? 0) > 1 && node.startedAt < Infinity
        ? { ...node, label: `${node.label} · ${startLabel(node.startedAt)}` }
        : node
    )
    .sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * Every source with a row down to `level`, plus every hidden one so it can be ticked again, each with its
 * row count. Groups stand only at the Group level, or while hidden; a source with no group stands there too,
 * as its chip does.
 */
export function activitySourceTree(
  rows: readonly ActivitySourceRow[],
  hiddenRows: readonly ActivitySourceRow[],
  hidden: ReadonlySet<string>,
  level: ActivitySourceLevel,
  naming: ActivitySourceNaming
): ActivitySourceNode[] {
  const limit = ACTIVITY_SOURCE_LEVELS.indexOf(level)
  const roots = new Map<string, Building>()
  const known = new Set<string>()
  const add = (row: ActivitySourceRow, step: number): void => {
    let siblings = roots
    row.path.forEach((key, index) => {
      let node = siblings.get(key)
      if (!node) {
        node = {
          key,
          label: (index === row.path.length - 1 && row.name) || naming.label(key),
          count: 0,
          bot: row.bot,
          rank: activitySourceRank(row.path, index),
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
  // A hidden source Orca no longer resolves still needs a row to tick it back.
  for (const key of hidden) {
    if (!known.has(key)) {
      add({ path: [key], bot: null }, 0)
    }
  }
  const kept = (node: Building, isRoot: boolean): ActivitySourceNode[] => {
    const children = arranged(
      Array.from(node.children.values()).flatMap((child) => kept(child, false)),
      naming
    )
    const isHidden = hidden.has(node.key)
    if (node.rank === 0 && level !== 'group' && !isHidden) {
      return children
    }
    return node.rank <= limit || isRoot || isHidden || children.length > 0
      ? [{ ...node, children }]
      : []
  }
  return arranged(
    Array.from(roots.values()).flatMap((node) => kept(node, true)),
    naming
  )
}

function flattened(nodes: readonly ActivitySourceNode[]): ActivitySourceNode[] {
  return nodes.flatMap((node) => [node, ...flattened(node.children)])
}

/** One chip per source at `level` with rows left after the hidden ones, named as the menu names it. */
export function activitySourceChips(
  rows: readonly ActivitySourceRow[],
  tree: readonly ActivitySourceNode[],
  hidden: ReadonlySet<string>,
  level: ActivitySourceLevel
): ActivitySourceNode[] {
  const named = new Map(flattened(tree).map((node) => [node.key, node]))
  const counts = new Map<string, number>()
  for (const { path } of rows) {
    if (!path.some((key) => hidden.has(key))) {
      const key = activityChipKey(path, level)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return Array.from(counts)
    .flatMap(([key, count]) => {
      const node = named.get(key)
      return node ? [{ ...node, count }] : []
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}
