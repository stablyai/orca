type TreeRow = { id: string }
type FolderParents = ReadonlyMap<string, { id: string }>

type TreeRail = { level: number; active: boolean }
export type BotSidebarTreeBranch = {
  depth: number
  rails: TreeRail[]
  continues: boolean
  active: boolean
  activeBelow: boolean
}

function ancestorsOf(key: string, parents: FolderParents): string[] {
  const path: string[] = []
  for (let parent = parents.get(key); parent; parent = parents.get(`folder:${parent.id}`)) {
    path.push(`folder:${parent.id}`)
  }
  return path.toReversed()
}

export function botSidebarTreeBranches(
  rows: readonly TreeRow[],
  parents: FolderParents | undefined,
  activeEntryId: string | undefined
) {
  const branches = new Map<string, BotSidebarTreeBranch>()
  const activePath = new Set<string>()
  let maxDepth = 1
  if (!parents?.size) {
    return { branches, activePath, maxDepth }
  }

  const lastChild = new Map<string, string>()
  const rowIndex = new Map<string, number>()
  rows.forEach((row, index) => {
    rowIndex.set(row.id, index)
    const parent = parents.get(row.id)
    if (parent) {
      lastChild.set(`folder:${parent.id}`, row.id)
    }
  })
  const activeChildIndex = new Map<string, number>()
  if (activeEntryId) {
    const path = [...ancestorsOf(activeEntryId, parents), activeEntryId]
    path.forEach((id, index) => {
      activePath.add(id)
      const child = path[index + 1]
      const childIndex = child ? rowIndex.get(child) : undefined
      if (childIndex !== undefined) {
        activeChildIndex.set(id, childIndex)
      }
    })
  }

  rows.forEach((row, index) => {
    const ancestors = ancestorsOf(row.id, parents)
    const depth = ancestors.length
    const parent = ancestors.at(-1)
    if (!parent) {
      return
    }
    maxDepth = Math.max(maxDepth, depth)
    const rails: TreeRail[] = []
    for (let level = 1; level < depth; level++) {
      const ancestor = ancestors[level - 1]!
      if (lastChild.get(ancestor) !== ancestors[level]) {
        rails.push({ level, active: (activeChildIndex.get(ancestor) ?? -1) > index })
      }
    }
    branches.set(row.id, {
      depth,
      rails,
      continues: lastChild.get(parent) !== row.id,
      active: activePath.has(row.id),
      activeBelow: (activeChildIndex.get(parent) ?? -1) > index
    })
  })
  return { branches, activePath, maxDepth }
}
