import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'

export function childNodePath(nodePath: string, side: 'first' | 'second'): string {
  return nodePath.length > 0 ? `${nodePath}.${side}` : side
}

/** What the main layout draws for `node` with the hidden (floating) leaf left out: a split beside
 *  that leaf collapses to its other child, kept at its real path so ratio writes reach it. */
export function resolveVisibleSplitNode(
  node: TabGroupLayoutNode,
  hiddenGroupId: string | undefined,
  nodePath: string
): { node: TabGroupLayoutNode; nodePath: string } | null {
  if (node.type === 'leaf') {
    return node.groupId === hiddenGroupId ? null : { node, nodePath }
  }
  const isHidden = (child: TabGroupLayoutNode): boolean =>
    child.type === 'leaf' && child.groupId === hiddenGroupId
  const shown = isHidden(node.first) ? 'second' : isHidden(node.second) ? 'first' : null
  return shown
    ? resolveVisibleSplitNode(node[shown], hiddenGroupId, childNodePath(nodePath, shown))
    : { node, nodePath }
}
