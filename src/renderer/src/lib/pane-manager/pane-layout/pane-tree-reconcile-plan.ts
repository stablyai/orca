import type { TerminalPaneLayoutNode } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { findPaneChildren } from './pane-tree-equalization'

export type DomLeafNode = {
  kind: 'leaf'
  el: HTMLElement
  leafId: string
  pane: ManagedPaneInternal
}

export type DomSplitNode = {
  kind: 'split'
  el: HTMLElement
  direction: 'vertical' | 'horizontal'
  divider: HTMLElement
  first: DomTreeNode
  second: DomTreeNode
}

export type DomTreeNode = DomLeafNode | DomSplitNode

export type SplitAlignment = 'normal' | 'keep-first-as-second' | 'keep-second-as-first'

type AlignmentScore = {
  stationary: number
  preferred: number
  alignment: SplitAlignment
}

export type ReconcilePlanNode =
  | {
      kind: 'leaf'
      target: Extract<TerminalPaneLayoutNode, { type: 'leaf' }>
      pane: ManagedPaneInternal
      stationary: boolean
    }
  | {
      kind: 'split'
      target: Extract<TerminalPaneLayoutNode, { type: 'split' }>
      reusedDom: DomSplitNode | null
      alignment: SplitAlignment
      first: ReconcilePlanNode
      second: ReconcilePlanNode
    }

function findDividers(split: HTMLElement): HTMLElement[] {
  return Array.from(split.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.classList.contains('pane-divider')
  )
}

export function snapshotDomTree(
  el: HTMLElement,
  paneByLeafId: ReadonlyMap<string, ManagedPaneInternal>,
  seenLeafIds: Set<string>
): DomTreeNode | null {
  if (el.classList.contains('pane')) {
    const leafId = el.dataset.leafId
    if (!leafId || seenLeafIds.has(leafId)) {
      return null
    }
    const pane = paneByLeafId.get(leafId)
    if (!pane || pane.container !== el) {
      return null
    }
    seenLeafIds.add(leafId)
    return { kind: 'leaf', el, leafId, pane }
  }
  if (!el.classList.contains('pane-split')) {
    return null
  }
  const [first, second, extra] = findPaneChildren(el)
  const [divider, extraDivider] = findDividers(el)
  if (!first || !second || extra || !divider || extraDivider) {
    return null
  }
  const firstNode = snapshotDomTree(first, paneByLeafId, seenLeafIds)
  const secondNode = snapshotDomTree(second, paneByLeafId, seenLeafIds)
  if (!firstNode || !secondNode) {
    return null
  }
  return {
    kind: 'split',
    el,
    direction: el.classList.contains('is-horizontal') ? 'horizontal' : 'vertical',
    divider,
    first: firstNode,
    second: secondNode
  }
}

function compareScores(a: AlignmentScore, b: AlignmentScore): number {
  if (a.stationary !== b.stationary) {
    return a.stationary - b.stationary
  }
  return a.preferred - b.preferred
}

/** Plan the reconciliation that maximizes stationary (never-detached) leaves, keeping the focused/active pane stationary on ties. */
export function planReconcile(
  layout: TerminalPaneLayoutNode,
  dom: DomTreeNode | null,
  paneByLeafId: ReadonlyMap<string, ManagedPaneInternal>,
  preferredLeafId: string | null
): ReconcilePlanNode {
  const memo = new Map<TerminalPaneLayoutNode, Map<DomTreeNode, AlignmentScore>>()

  const score = (target: TerminalPaneLayoutNode, current: DomTreeNode): AlignmentScore => {
    let byDom = memo.get(target)
    const cached = byDom?.get(current)
    if (cached) {
      return cached
    }
    let result: AlignmentScore
    if (target.type === 'leaf') {
      result =
        current.kind === 'leaf' && current.leafId === target.leafId
          ? {
              stationary: 1,
              preferred: current.leafId === preferredLeafId ? 1 : 0,
              alignment: 'normal'
            }
          : { stationary: 0, preferred: 0, alignment: 'normal' }
    } else if (current.kind !== 'split') {
      result = { stationary: 0, preferred: 0, alignment: 'normal' }
    } else {
      const normalFirst = score(target.first, current.first)
      const normalSecond = score(target.second, current.second)
      let best: AlignmentScore = {
        stationary: normalFirst.stationary + normalSecond.stationary,
        preferred: normalFirst.preferred + normalSecond.preferred,
        alignment: 'normal'
      }
      const keepFirst = score(target.second, current.first)
      if (compareScores(keepFirst, best) > 0) {
        best = {
          stationary: keepFirst.stationary,
          preferred: keepFirst.preferred,
          alignment: 'keep-first-as-second'
        }
      }
      const keepSecond = score(target.first, current.second)
      if (compareScores(keepSecond, best) > 0) {
        best = {
          stationary: keepSecond.stationary,
          preferred: keepSecond.preferred,
          alignment: 'keep-second-as-first'
        }
      }
      result = best
    }
    if (!byDom) {
      byDom = new Map()
      memo.set(target, byDom)
    }
    byDom.set(current, result)
    return result
  }

  const materialize = (
    target: TerminalPaneLayoutNode,
    current: DomTreeNode | null
  ): ReconcilePlanNode => {
    if (target.type === 'leaf') {
      const pane = paneByLeafId.get(target.leafId)!
      const stationary = current?.kind === 'leaf' && current.leafId === target.leafId
      return { kind: 'leaf', target, pane, stationary }
    }
    if (current?.kind !== 'split') {
      return {
        kind: 'split',
        target,
        reusedDom: null,
        alignment: 'normal',
        first: materialize(target.first, null),
        second: materialize(target.second, null)
      }
    }
    const { alignment } = score(target, current)
    if (alignment === 'keep-first-as-second') {
      return {
        kind: 'split',
        target,
        reusedDom: current,
        alignment,
        first: materialize(target.first, null),
        second: materialize(target.second, current.first)
      }
    }
    if (alignment === 'keep-second-as-first') {
      return {
        kind: 'split',
        target,
        reusedDom: current,
        alignment,
        first: materialize(target.first, current.second),
        second: materialize(target.second, null)
      }
    }
    return {
      kind: 'split',
      target,
      reusedDom: current,
      alignment: 'normal',
      first: materialize(target.first, current.first),
      second: materialize(target.second, current.second)
    }
  }

  return materialize(layout, dom)
}

export function collectPlanRetention(
  plan: ReconcilePlanNode,
  stationaryPanes: Set<ManagedPaneInternal>,
  reusedSplits: Set<HTMLElement>
): void {
  if (plan.kind === 'leaf') {
    if (plan.stationary) {
      stationaryPanes.add(plan.pane)
    }
    return
  }
  if (plan.reusedDom) {
    reusedSplits.add(plan.reusedDom.el)
  }
  collectPlanRetention(plan.first, stationaryPanes, reusedSplits)
  collectPlanRetention(plan.second, stationaryPanes, reusedSplits)
}

export function collectRetiredSplits(
  dom: DomTreeNode,
  reusedSplits: ReadonlySet<HTMLElement>,
  into: DomSplitNode[]
): void {
  if (dom.kind === 'leaf') {
    return
  }
  if (!reusedSplits.has(dom.el)) {
    into.push(dom)
  }
  collectRetiredSplits(dom.first, reusedSplits, into)
  collectRetiredSplits(dom.second, reusedSplits, into)
}
