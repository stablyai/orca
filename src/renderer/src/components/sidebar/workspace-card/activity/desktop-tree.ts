import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'
export type DesktopTree = {
  children: Map<string, string[]>
  parents: Map<string, string>
  detached: ReadonlySet<string>
  roots: readonly string[]
}

export function projectDesktopTree(
  roots: readonly string[],
  pairs: [string, string][],
  detached: ReadonlySet<string> = new Set()
): DesktopTree {
  const keys = new Map(roots.map((key) => [chatPaneKeySessionId(key), key]))
  const parents = new Map<string, string>()
  const children = new Map<string, string[]>()
  for (const [child, parent] of pairs) {
    const from = keys.get(child)
    const to = keys.get(parent)
    if (from && to && !detached.has(from)) {
      parents.set(from, to)
    }
  }
  const visible = roots.filter((key) => {
    const parent = parents.get(key)
    if (!parent) {
      return true
    }
    const list = children.get(parent) ?? []
    list.push(key)
    children.set(parent, list)
    return false
  })
  return { roots: visible, parents, children, detached }
}
