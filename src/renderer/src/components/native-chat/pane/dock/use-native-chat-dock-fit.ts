import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import {
  NATIVE_CHAT_DOCK_FIT_ATTRIBUTE,
  NATIVE_CHAT_DOCK_INVALIDATE_EVENT,
  NATIVE_CHAT_DOCK_ITEM_SELECTOR,
  NATIVE_CHAT_DOCK_OBSERVED_SELECTOR,
  currentNativeChatDockFitLevel,
  invalidateNativeChatDockFit,
  runNativeChatDockFit
} from './native-chat-dock-fit'

const ANSWER_FIELD_ATTRIBUTE = 'data-native-chat-answer-field'

/** Keep the dock's controls reachable in a short pane: re-fit whenever an observed box or the dock's items change. */
export function useNativeChatDockFit(dockRef: RefObject<HTMLElement | null>, active = true): void {
  useLayoutEffect(() => {
    const dock = dockRef.current
    // From the dock, not a ref: an ancestor's ref is not attached yet when this child's layout effect runs.
    const root = dock?.closest<HTMLElement>('[data-native-chat-root]')
    if (!active || !root || !dock || typeof ResizeObserver === 'undefined') {
      return
    }
    return watchNativeChatDock(root, dock)
  }, [active, dockRef])
  // Clear the root's fit attribute only when the dock itself leaves the tree, not on visibility hide.
  useLayoutEffect(() => {
    const root = dockRef.current?.closest<HTMLElement>('[data-native-chat-root]')
    return () => {
      root?.removeAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)
    }
  }, [dockRef])
}

/** Re-fit on any observed size change, newly mounted box, invalidation or capped-field content change; returns the teardown. */
function watchNativeChatDock(root: HTMLElement, dock: HTMLElement): () => void {
  let queued = false
  let queuedGrowthOnly = false
  let disposed = false
  let skipNextSelfResize = false
  const boxHeights = new WeakMap<Element, number>()
  let release: Animation | undefined
  let contentHeights = new WeakMap<Element, number>()
  const run = (growthOnly = false): void => {
    queued = false
    queuedGrowthOnly = false
    // A pass queued before teardown must not mark a root the dock has left.
    if (!disposed) {
      const from = growthOnly ? currentNativeChatDockFitLevel(root) : 0
      const before = root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ?? ''
      const start = performance.now()
      runNativeChatDockFit(root, dock, from)
      const after = root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ?? ''
      if (!after) {
        contentHeights = new WeakMap()
      }
      skipNextSelfResize = after !== before
      // Dev builds attribute the pass in the performance timeline; production records nothing.
      if (import.meta.env.DEV) {
        performance.measure('native-chat-dock-fit', { start })
      }
    }
  }
  // Coalesce invalidations from one commit; a microtask still runs before the browser paints.
  const schedule = (growthOnly = false): void => {
    skipNextSelfResize = false
    if (!queued) {
      queued = true
      queuedGrowthOnly = growthOnly
      queueMicrotask(() => run(queuedGrowthOnly))
    } else if (!growthOnly) {
      queuedGrowthOnly = false
    }
  }
  // Resize callbacks run after layout and before paint, so a level change never shows a stale frame.
  const resize = new ResizeObserver((entries) => {
    let allGrew = entries.length > 0
    for (const entry of entries) {
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
      const previous = boxHeights.get(entry.target)
      boxHeights.set(entry.target, height)
      if (entry.target === root || previous === undefined || height <= previous) {
        allGrew = false
      }
    }
    if (
      skipNextSelfResize &&
      entries.every(
        ({ target }) => target !== root && !target.hasAttribute('data-native-chat-dock-content')
      )
    ) {
      skipNextSelfResize = false
      return
    }
    skipNextSelfResize = false
    run(allGrew)
  })
  const observed = new WeakSet<Element>()
  const observeNew = (): boolean => {
    let added = false
    // The root too: a taller pane grows only the transcript, so no dock box changes to report the room.
    const targets = [
      root,
      dock,
      ...dock.querySelectorAll(NATIVE_CHAT_DOCK_ITEM_SELECTOR),
      ...dock.querySelectorAll(NATIVE_CHAT_DOCK_OBSERVED_SELECTOR)
    ]
    for (const target of targets) {
      if (!observed.has(target)) {
        observed.add(target)
        resize.observe(target)
        added = true
      }
    }
    return added
  }
  observeNew()
  run()
  // Ease the dock into its new position without animating its measured layout.
  const easeRelease = (): void => {
    const previous = boxHeights.get(dock)
    if (
      !previous ||
      root.hasAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ||
      dock.querySelector('[data-native-chat-dock-animating]') ||
      readPrefersReducedMotion()
    ) {
      return
    }
    const height = dock.offsetHeight
    const freed = previous - height
    if (!height || Math.abs(freed) < 2) {
      return
    }
    boxHeights.set(dock, height)
    const remaining =
      release?.playState === 'running'
        ? -new DOMMatrixReadOnly(getComputedStyle(dock).transform).m42
        : 0
    release?.cancel()
    if (freed + remaining > 1) {
      release = dock.animate?.(
        [{ transform: `translateY(${-freed - remaining}px)` }, { transform: 'translateY(0px)' }],
        {
          duration: 180,
          easing: 'ease-out'
        }
      )
    }
  }
  // Observe newly mounted boxes and hidden toggles on display:contents wrappers (e.g. collapsed cards).
  const mutations = new MutationObserver((records) => {
    const added = observeNew()
    const resized = records.some(
      (record) =>
        record.type === 'attributes' ||
        (record.removedNodes.length > 0 &&
          (record.target === dock ||
            (record.target instanceof Element &&
              record.target.closest('[data-native-chat-queue], [data-native-chat-dock-contents]'))))
    )
    if (resized) {
      easeRelease()
    }
    const visibilityChanged = records.some(
      (record) =>
        record.type === 'attributes' &&
        record.target instanceof Element &&
        record.target.hasAttribute('data-native-chat-dock-contents')
    )
    if (added || visibilityChanged) {
      schedule()
    }
  })
  mutations.observe(dock, {
    childList: true,
    subtree: true,
    attributeFilter: ['hidden', 'data-composer-has-notices']
  })
  const onInvalidate = (): void => schedule()
  dock.addEventListener(NATIVE_CHAT_DOCK_INVALIDATE_EVENT, onInvalidate)
  // A capped field keeps its box while its text shrinks, so while a fallback holds, a change in
  // its content height (not every keystroke) asks for a pass that may lift the cap.
  // Uncapped answer fields resize their own box (observed above); skipping them avoids duplicate passes.
  const input = (event: Event): void => {
    const field = event.target
    if (
      !(field instanceof HTMLElement) ||
      field.hasAttribute(ANSWER_FIELD_ATTRIBUTE) ||
      !root.hasAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)
    ) {
      return
    }
    const height = field.scrollHeight
    const previous = contentHeights.get(field)
    if (previous !== height) {
      contentHeights.set(field, height)
      schedule(previous !== undefined && height > previous)
    }
  }
  dock.addEventListener('input', input)
  return () => {
    disposed = true
    release?.cancel()
    resize.disconnect()
    mutations.disconnect()
    dock.removeEventListener(NATIVE_CHAT_DOCK_INVALIDATE_EVENT, onInvalidate)
    dock.removeEventListener('input', input)
  }
}

function subscribeToFit(element: Element | null, onChange: () => void): () => void {
  const root = element?.closest('[data-native-chat-root]')
  if (!root) {
    return () => {}
  }
  const observer = new MutationObserver(onChange)
  observer.observe(root, { attributes: true, attributeFilter: [NATIVE_CHAT_DOCK_FIT_ATTRIBUTE] })
  return () => observer.disconnect()
}

/** Mirrors one fit token for semantics (aria-expanded); layout reads the attribute through CSS, not this. */
export function useNativeChatDockFitToken(
  ref: RefObject<HTMLElement | null>,
  token: string
): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeToFit(ref.current, onChange),
    [ref]
  )
  return useSyncExternalStore(
    subscribe,
    () =>
      (
        ref.current
          ?.closest('[data-native-chat-root]')
          ?.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ?? ''
      )
        .split(' ')
        .includes(token),
    () => false
  )
}

/** Ask the dock to re-fit when any of `inputs` changes (a new step, a countdown line): a change that no
 *  observed box shows. Compared by identity, so an unchanged render costs no fit pass. */
export function useNativeChatDockRefit(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  inputs: readonly unknown[]
): void {
  const last = useRef<readonly unknown[] | null>(null)
  useLayoutEffect(() => {
    const previous = last.current
    last.current = inputs
    const changed =
      previous === null ||
      previous.length !== inputs.length ||
      inputs.some((input, i) => !Object.is(input, previous[i]))
    if (active && changed && ref.current) {
      invalidateNativeChatDockFit(ref.current)
    }
  })
}
