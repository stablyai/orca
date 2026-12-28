export type Placement = {
  archived?: boolean
  section?: string
  project?: string
  detached?: boolean
}
export type Layout = { enabled: boolean; items: Map<string, Placement> }
export type Move = { key: string; kind: 'project' | 'section'; name?: string; suggestion?: string }
export function decodeLayout(value: string | null): Layout {
  const empty = { enabled: false, items: new Map<string, Placement>() }
  if (!value) {
    return empty
  }
  try {
    const data = JSON.parse(value)
    if (!Array.isArray(data?.items)) {
      return empty
    }
    for (const entry of data.items) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') {
        continue
      }
      const [key, item] = entry
      const name = (s: unknown) =>
        typeof s === 'string' ? s.trim().slice(0, 80) || undefined : undefined
      empty.items.set(key, {
        archived: item?.archived === true,
        detached: item?.detached === true,
        section: name(item?.section),
        project: name(item?.project)
      })
    }
    empty.enabled = data.enabled === true
  } catch {
    return empty
  }
  return empty
}
export function encodeLayout(layout: Layout) {
  return JSON.stringify({ enabled: layout.enabled, items: [...layout.items] })
}
export function updateLayout(layout: Layout, key: string, change: Placement) {
  const items = new Map(layout.items)
  const next = { ...items.get(key), ...change }
  if (next.archived || next.detached || next.section || next.project) {
    items.set(key, next)
  } else {
    items.delete(key)
  }
  return { ...layout, items }
}
export function groupRoots(roots: readonly string[], items: ReadonlyMap<string, Placement>) {
  const groups = new Map<string, { project?: string; section?: string; keys: string[] }>()
  for (const key of roots) {
    const { project, section } = items.get(key) ?? {}
    const id = JSON.stringify([project, section])
    const group: { project?: string; section?: string; keys: string[] } = groups.get(id) ?? {
      project,
      section,
      keys: []
    }
    group.keys.push(key)
    groups.set(id, group)
  }
  return new Map(
    [...groups].sort(
      ([, a], [, b]) =>
        Number(Boolean(a.project || a.section)) - Number(Boolean(b.project || b.section))
    )
  )
}
