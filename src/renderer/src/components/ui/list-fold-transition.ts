import { flushSync } from 'react-dom'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

type ViewTransitionContainer = HTMLElement & {
  startViewTransition?: Document['startViewTransition']
}

type ActiveTransitionState = {
  transition: ViewTransition
  tagged: HTMLElement[]
}

const NAME_PREFIX = 'lf-'
const activeListFolds = new WeakMap<HTMLElement, ActiveTransitionState>()

function clearTaggedNames(tagged: HTMLElement[]): void {
  for (const el of tagged) {
    el.style.viewTransitionName = ''
  }
}

/**
 * Animates a virtualized or flat-sibling list fold inside an element-scoped View Transition.
 * Elements inside the viewport bearing `data-list-fold-key` keep matching transition names
 * across the update so surviving rows and headers glide smoothly while folded rows fade/clip.
 */
export function animateListFold(
  controlOrContainer: HTMLElement | null | undefined,
  toggle: () => void,
  viewportSelector = '[data-list-fold-viewport]',
  itemKeyAttr = 'data-list-fold-key',
  /** A second transition type, for styling some folds apart. */
  variant?: string
): void {
  const viewport = controlOrContainer?.closest<ViewTransitionContainer>(viewportSelector) ?? null
  if (
    !viewport?.startViewTransition ||
    viewport.ownerDocument.hidden ||
    readPrefersReducedMotion()
  ) {
    toggle()
    return
  }

  const prev = activeListFolds.get(viewport)
  if (prev) {
    clearTaggedNames(prev.tagged)
    prev.transition.skipTransition()
    activeListFolds.delete(viewport)
  }

  const keyToName = new Map<string, string>()
  const tagged: HTMLElement[] = []
  let seq = 0
  const itemSelector = `[${itemKeyAttr}]`

  const tagVisibleItems = (): void => {
    const items = viewport.querySelectorAll<HTMLElement>(itemSelector)
    const used = new Set<string>()
    for (const el of items) {
      const key = el.getAttribute(itemKeyAttr)
      if (!key || used.has(key)) {
        continue
      }
      used.add(key)
      let name = keyToName.get(key)
      if (!name) {
        name = `${NAME_PREFIX}${seq++}`
        keyToName.set(key, name)
      }
      el.style.viewTransitionName = name
      tagged.push(el)
    }
  }

  tagVisibleItems()

  let transition: ViewTransition
  try {
    transition = viewport.startViewTransition({
      types: variant ? ['list-fold', variant] : ['list-fold'],
      update: () => {
        flushSync(toggle)
        // Names go by key: a remounted node takes its item's, and a node reused for another item
        // drops the old one. Unchanged rows are left alone.
        const items = viewport.querySelectorAll<HTMLElement>(itemSelector)
        const used = new Set<string>()
        for (const el of items) {
          const key = el.getAttribute(itemKeyAttr)
          const name = key && !used.has(key) ? keyToName.get(key) : undefined
          const current = el.style.viewTransitionName
          if (key && name) {
            used.add(key)
            if (current !== name) {
              el.style.viewTransitionName = name
              tagged.push(el)
            }
          } else if (current?.startsWith(NAME_PREFIX)) {
            el.style.viewTransitionName = ''
          }
        }
      }
    })
  } catch {
    clearTaggedNames(tagged)
    toggle()
    return
  }

  const state: ActiveTransitionState = { transition, tagged }
  activeListFolds.set(viewport, state)
  // The snapshot covers the list and swallows its scrolling, so a scroll ends the motion.
  const yieldToScroll = (): void => transition.skipTransition()
  viewport.addEventListener('wheel', yieldToScroll, { passive: true })

  void transition.ready.catch((error: unknown) => {
    if (error instanceof DOMException && ['AbortError', 'InvalidStateError'].includes(error.name)) {
      return
    }
    throw error
  })
  void transition.finished.finally(() => {
    viewport.removeEventListener('wheel', yieldToScroll)
    clearTaggedNames(tagged)
    if (activeListFolds.get(viewport) === state) {
      activeListFolds.delete(viewport)
    }
  })
}
