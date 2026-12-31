import { terminalRedraw } from '../../terminal/document/terminal-canvas-redraw'

/** A still copy of part of the session, to move or fade after the real one has changed. */
export type SessionLook = {
  readonly node: HTMLElement
  readonly scrolled: readonly { node: Element; top: number; left: number }[]
  readonly width: number
  readonly height: number
}

function isTransparent(element: Element, root: Element): boolean {
  for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
    if (getComputedStyle(node).opacity === '0') {
      return true
    }
  }
  return false
}

function videoStill(video: HTMLVideoElement, copy: HTMLVideoElement): HTMLCanvasElement {
  const still = document.createElement('canvas')
  still.width = video.videoWidth
  still.height = video.videoHeight
  still.className = copy.className
  still.style.cssText = copy.style.cssText
  still.getContext('2d')?.drawImage(video, 0, 0)
  return still
}

/** Null when there is nothing to show, or a terminal's screen can't be copied right now. */
export function takeSessionLook(source: HTMLElement): SessionLook | null {
  // Under another screen it has no size, and nobody to show a motion to.
  const copy = source.clientWidth > 0 ? source.cloneNode(true) : null
  if (!(copy instanceof HTMLElement)) {
    return null
  }
  const copies = copy.querySelectorAll('*')
  const scrolled: { node: Element; top: number; left: number }[] = []
  for (const [index, original] of source.querySelectorAll('*').entries()) {
    const node = copies[index]
    const redraw = terminalRedraw(original)
    // A chat or a terminal kept behind the page stays out of its copy.
    if (
      (original instanceof HTMLElement && original.style.display === 'none') ||
      (redraw && isTransparent(original, source))
    ) {
      node.replaceChildren()
    } else if (redraw && original.querySelector('canvas') && !redraw()) {
      return null
    }
    if (original.scrollTop !== 0 || original.scrollLeft !== 0) {
      scrolled.push({ node, top: original.scrollTop, left: original.scrollLeft })
    }
    if (original instanceof HTMLCanvasElement && node instanceof HTMLCanvasElement) {
      if (original.width > 0 && original.height > 0 && copy.contains(node)) {
        node.getContext('2d')?.drawImage(original, 0, 0)
      }
    } else if (node instanceof HTMLIFrameElement) {
      // It would load its page again.
      node.removeAttribute('src')
      node.removeAttribute('srcdoc')
    } else if (original instanceof HTMLVideoElement && node instanceof HTMLVideoElement) {
      // A copy starts over, and with sound.
      node.removeAttribute('autoplay')
      if (original.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        node.replaceWith(videoStill(original, node))
      }
    }
  }
  copy.style.removeProperty('transform')
  copy.style.removeProperty('will-change')
  Object.assign(copy.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  return { node: copy, scrolled, width: source.clientWidth, height: source.clientHeight }
}

/** Puts a look in `host` as it was taken; the result takes it out again. */
export function showSessionLook(look: SessionLook, host: HTMLElement): () => void {
  host.append(look.node)
  for (const { node, top, left } of look.scrolled) {
    node.scrollTo({ top, left, behavior: 'instant' })
  }
  // A copied entrance would play again.
  for (const animation of look.node.getAnimations({ subtree: true })) {
    if (animation.effect?.getComputedTiming().endTime !== Infinity) {
      animation.finish()
    }
  }
  return () => {
    if (look.node.parentNode === host) {
      look.node.remove()
    }
  }
}

const KEPT_LOOKS = 4

/** How the last few tabs looked when they were left, for a swipe back to them. */
export class SessionLooks {
  private readonly looks = new Map<string, { look: SessionLook; ground: string }>()

  /** A tab that couldn't be copied gives up its last look, which is no longer how it was left. */
  keep(tabId: string, look: SessionLook | null, ground: string): void {
    this.looks.delete(tabId)
    if (look) {
      this.looks.set(tabId, { look, ground })
    }
    for (const oldest of this.looks.keys()) {
      if (this.looks.size <= KEPT_LOOKS) {
        break
      }
      this.looks.delete(oldest)
    }
  }

  /** Null once the page has another size or colour scheme. */
  get(tabId: string, width: number, height: number, ground: string): SessionLook | null {
    const kept = this.looks.get(tabId)
    return kept?.ground === ground &&
      Math.abs(kept.look.width - width) < 1 &&
      Math.abs(kept.look.height - height) < 1
      ? kept.look
      : null
  }
}
