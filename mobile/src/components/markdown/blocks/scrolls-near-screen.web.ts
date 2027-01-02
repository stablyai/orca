const NEAR_PX = 300
const REST_MS = 150

const lists = new WeakMap<Element, IntersectionObserver>()

function setScrolls(scroller: HTMLElement, near: boolean): void {
  // One scrolled sideways stays a scroller, which alone keeps its place.
  const still = !near && scroller.scrollLeft === 0
  scroller.style.overflow = still ? 'clip' : ''
  scroller.style.transform = still ? 'none' : ''
}

/** Changes scrollers only while the list rests: mid-flick, Safari shows the changed one empty. */
function connectList(list: HTMLElement): IntersectionObserver {
  const changed = new Map<HTMLElement, boolean>()
  let touching = false
  let rest: ReturnType<typeof setTimeout> | undefined
  const apply = (): void => {
    rest = undefined
    changed.forEach((near, scroller) => setScrolls(scroller, near))
    changed.clear()
  }
  const moved = (): void => {
    clearTimeout(rest)
    rest = touching ? undefined : setTimeout(apply, REST_MS)
  }
  const passive = { passive: true, capture: true }
  const onTouch = (event: TouchEvent): void => {
    touching = event.touches.length > 0
    moved()
    if (event.type === 'touchstart') {
      // A finger lifted off an element since removed is heard only there.
      event.target?.addEventListener('touchend', onTouchEnd, passive)
      event.target?.addEventListener('touchcancel', onTouchEnd, passive)
    }
  }
  const onTouchEnd = (event: Event): void => {
    event.target?.removeEventListener('touchend', onTouchEnd, passive)
    event.target?.removeEventListener('touchcancel', onTouchEnd, passive)
    if (event instanceof TouchEvent) {
      onTouch(event)
    }
  }
  const moving = (): boolean => touching || rest !== undefined
  list.addEventListener('touchstart', onTouch, passive)
  list.addEventListener('wheel', moved, passive)
  // A glide runs on after the finger; following a growing reply scrolls too, but starts at rest.
  list.addEventListener('scroll', () => moving() && moved(), passive)
  return new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (target instanceof HTMLElement) {
          changed.set(target, isIntersecting)
        }
      }
      if (!moving()) {
        apply()
      }
    },
    { root: list, rootMargin: `${NEAR_PX}px 0px` }
  )
}

/** Each sideways scroller in a chat is a layer of its own that costs every frame, so one far off
 *  screen is drawn as plain content until it comes near. */
export function scrollsNearScreen(node: unknown): void {
  const scroller = node instanceof HTMLElement ? node : null
  const element = scroller?.closest<HTMLElement>('[data-chat-end-anchored]')
  if (!scroller || !element) {
    return
  }
  const list = lists.get(element) ?? connectList(element)
  lists.set(element, list)
  list.observe(scroller)
}
