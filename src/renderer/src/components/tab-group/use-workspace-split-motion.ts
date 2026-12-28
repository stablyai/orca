import { useCallback, useLayoutEffect, useRef } from 'react'
import { findFirstLeaf } from '#shared/workspace-layout/tab-groups/tab-group-layout-tree'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { tabGroupLayoutEqual } from '@/runtime/web-session-tabs-sync/placement/tab-group-layout-tree'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveTabGroupEdgesById } from './panel/tab-group-frame'

const timing = { duration: 180, easing: 'cubic-bezier(0.22, 0.7, 0.25, 1)' }

type Split = Extract<TabGroupLayoutNode, { type: 'split' }>
type RatioMotion = { node: Split; from: number; to: number }
type Running = Map<Animation, RatioMotion | undefined>

function cancelMotion(running: Running): void {
  for (const animation of running.keys()) {
    animation.cancel()
  }
  running.clear()
}

function animateSplitChange(
  element: Element,
  before: TabGroupLayoutNode,
  layout: TabGroupLayoutNode,
  running: Running
): void {
  const oldIds = resolveTabGroupEdgesById(before)
  const newIds = resolveTabGroupEdgesById(layout)
  if (Math.abs(oldIds.size - newIds.size) !== 1) {
    if (running.size && !tabGroupLayoutEqual(before, layout)) {
      cancelMotion(running)
    }
    return
  }
  const [smaller, larger] = oldIds.size < newIds.size ? [oldIds, newIds] : [newIds, oldIds]
  for (const id of smaller.keys()) {
    if (!larger.has(id)) {
      cancelMotion(running)
      return
    }
  }

  // A second split may land before the previous animation reached its saved ratios.
  const interrupted = new Map<string, number>()
  for (const [animation, motion] of running) {
    if (motion) {
      const { node, from, to } = motion
      const progress = animation.effect?.getComputedTiming().progress ?? 0
      interrupted.set(findFirstLeaf(node.second), from + (to - from) * progress)
    }
  }
  cancelMotion(running)
  const play = (target: Element, keyframes: Keyframe[], motion?: RatioMotion): void => {
    const animation = target.animate(keyframes, timing)
    running.set(animation, motion)
    animation.onfinish = () => running.delete(animation)
  }
  function visit(el: Element, old: TabGroupLayoutNode, next: TabGroupLayoutNode): void {
    let ratio = 0.5
    if (old.type === 'split') {
      ratio =
        (interrupted.size ? interrupted.get(findFirstLeaf(old.second)) : undefined) ??
        old.ratio ??
        0.5
      const firstGone = old.first.type === 'leaf' && !newIds.has(old.first.groupId)
      const secondGone = old.second.type === 'leaf' && !newIds.has(old.second.groupId)
      if (firstGone || secondGone) {
        // The promoted sibling expands into the vacated side, even when the last divider is gone.
        const horizontal = old.direction === 'horizontal'
        const edge = horizontal
          ? firstGone
            ? 'marginLeft'
            : 'marginRight'
          : firstGone
            ? 'marginTop'
            : 'marginBottom'
        const size = el.getBoundingClientRect()[horizontal ? 'width' : 'height']
        play(el, [{ [edge]: `${size * (firstGone ? ratio : 1 - ratio)}px` }, {}])
        visit(el, firstGone ? old.second : old.first, next)
        return
      }
    }
    if (next.type !== 'split') {
      return
    }
    const firstNew = next.first.type === 'leaf' && !oldIds.has(next.first.groupId)
    const secondNew = next.second.type === 'leaf' && !oldIds.has(next.second.groupId)
    const from = firstNew ? 0 : secondNew ? 1 : ratio
    const to = next.ratio ?? 0.5
    const first = el.firstElementChild
    const second = el.lastElementChild
    if (!first || !second) {
      return
    }
    if (from !== to) {
      play(first, [{ flexGrow: from }, { flexGrow: to }], { node: next, from, to })
      play(second, [{ flexGrow: 1 - from }, { flexGrow: 1 - to }])
    }
    if (!firstNew && !secondNew && old.type === 'split') {
      if (first.firstElementChild) {
        visit(first.firstElementChild, old.first, next.first)
      }
      if (second.firstElementChild) {
        visit(second.firstElementChild, old.second, next.second)
      }
    }
  }
  visit(element, before, layout)
}

export function useWorkspaceSplitMotion(layout: TabGroupLayoutNode, visible: boolean) {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAnimateWorkspaceSplits === true
  )
  const host = useRef<HTMLDivElement>(null)
  const previous = useRef<TabGroupLayoutNode | null>(null)
  const running = useRef<Running>(new Map())
  const stop = useCallback(() => cancelMotion(running.current), [])

  useLayoutEffect(() => (visible && enabled ? stop : undefined), [visible, enabled, stop])

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = visible && enabled ? layout : null
    const element = host.current?.firstElementChild
    if (before && previous.current && element && !readPrefersReducedMotion()) {
      animateSplitChange(element, before, layout, running.current)
    }
  }, [layout, enabled, visible])

  return { ref: host, onPointerDownCapture: enabled ? stop : undefined }
}
