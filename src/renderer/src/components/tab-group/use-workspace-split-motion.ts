import { useCallback, useLayoutEffect, useRef } from 'react'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveTabGroupEdgesById } from './panel/tab-group-frame'

const timing = { duration: 180, easing: 'cubic-bezier(0.22, 0.7, 0.25, 1)' }

function cancelMotion(running: Set<Animation>): void {
  for (const animation of running) {
    animation.cancel()
  }
  running.clear()
}

function animateSplitChange(
  element: Element,
  before: TabGroupLayoutNode,
  layout: TabGroupLayoutNode,
  running: Set<Animation>
): void {
  const oldIds = resolveTabGroupEdgesById(before)
  const newIds = resolveTabGroupEdgesById(layout)
  if (Math.abs(oldIds.size - newIds.size) !== 1) {
    return
  }
  const [smaller, larger] = oldIds.size < newIds.size ? [oldIds, newIds] : [newIds, oldIds]
  for (const id of smaller.keys()) {
    if (!larger.has(id)) {
      return
    }
  }

  cancelMotion(running)
  const play = (target: Element, from: Keyframe): void => {
    const animation = target.animate([from, {}], timing)
    running.add(animation)
    animation.onfinish = () => running.delete(animation)
  }
  function visit(el: Element, old: TabGroupLayoutNode, next: TabGroupLayoutNode): void {
    if (old.type === 'split') {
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
        const ratio = old.ratio ?? 0.5
        play(el, { [edge]: `${size * (firstGone ? ratio : 1 - ratio)}px` })
        return
      }
    }
    if (next.type !== 'split') {
      return
    }
    const firstNew = next.first.type === 'leaf' && !oldIds.has(next.first.groupId)
    const secondNew = next.second.type === 'leaf' && !oldIds.has(next.second.groupId)
    const from = firstNew ? 0 : secondNew ? 1 : old.type === 'split' ? (old.ratio ?? 0.5) : 0.5
    const first = el.firstElementChild
    const second = el.lastElementChild
    if (!first || !second) {
      return
    }
    if (from !== (next.ratio ?? 0.5)) {
      play(first, { flexGrow: from })
      play(second, { flexGrow: 1 - from })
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
  const running = useRef(new Set<Animation>())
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
