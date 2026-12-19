import { constrainedSplitRatio } from '../../components/tab-group/panel/constrained-split-ratio'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode
} from '../../../../shared/workspace-layout/terminal-tab-types'
import {
  firstLayoutLeafId,
  layoutContainsLeafId
} from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { GroupSide } from '../../../../shared/workspace-layout/workspace-layout-command-types'

type Target = { groupId: string; leafId: string | null }
type Split = { across: boolean; ratio: number; first: Node; second: Node }
type Node = Split | Target

export function adjacentWorkspaceSplit(
  layout: TabGroupLayoutNode,
  sourceGroupId: string,
  side: GroupSide,
  terminalForGroup: (groupId: string) => TerminalLayoutSnapshot | undefined
): Target | null {
  const horizontal = side === 'left' || side === 'right'
  const forward = side === 'right' || side === 'down'
  let sourceLeafId: string | null = null

  function build(node: TabGroupLayoutNode | TerminalPaneLayoutNode, groupId?: string): Node {
    if (node.type === 'split') {
      // Groups name the layout axis, terminal panes name the divider.
      const sideBySide = node.direction === (groupId === undefined ? 'horizontal' : 'vertical')
      return {
        across: sideBySide === horizontal,
        ratio:
          (groupId === undefined ? constrainedSplitRatio(node) : undefined) ?? node.ratio ?? 0.5,
        first: build(node.first, groupId),
        second: build(node.second, groupId)
      }
    }
    if ('leafId' in node) {
      return { groupId: groupId!, leafId: node.leafId }
    }
    const terminal = terminalForGroup(node.groupId)
    if (!terminal?.root || terminal.expandedLeafId) {
      return { groupId: node.groupId, leafId: terminal?.expandedLeafId ?? null }
    }
    if (node.groupId === sourceGroupId) {
      sourceLeafId =
        terminal.activeLeafId && layoutContainsLeafId(terminal.root, terminal.activeLeafId)
          ? terminal.activeLeafId
          : firstLayoutLeafId(terminal.root)
    }
    return build(terminal.root, node.groupId)
  }

  // Follow the source's center along the shared edge, even across unequal splits.
  function enter(node: Node, offset: number): Target {
    if ('groupId' in node) {
      return node
    }
    if (node.across) {
      return enter(forward ? node.first : node.second, offset)
    }
    return offset <= node.ratio
      ? enter(node.first, offset / node.ratio)
      : enter(node.second, (offset - node.ratio) / (1 - node.ratio))
  }

  // A number is the source's relative position until we reach a split we can cross.
  function search(node: Node): Target | number | null {
    if ('groupId' in node) {
      return node.groupId === sourceGroupId && (!sourceLeafId || node.leafId === sourceLeafId)
        ? 0.5
        : null
    }
    const first = search(node.first)
    const result = first ?? search(node.second)
    if (typeof result !== 'number') {
      return result
    }
    if (!node.across) {
      return first !== null ? result * node.ratio : node.ratio + result * (1 - node.ratio)
    }
    return (first !== null) === forward ? enter(forward ? node.second : node.first, result) : result
  }

  const result = search(build(layout))
  return typeof result === 'number' ? null : result
}
