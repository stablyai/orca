import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

// Set on the root by theme-composer.ts only while the theme asks for it and motion is allowed.
const THEME_ATTRIBUTE = 'data-theme-composer-smooth-caret'
// On the editor while the drawn caret stands in for the system one; CSS hides the system caret.
const ACTIVE_ATTRIBUTE = 'data-smooth-caret'

class SmoothCaretView {
  private readonly caret = document.createElement('div')
  private frame = 0
  private placed = false
  private blinkPhase = false
  // Whether the next measure animates (a typed or moved caret) or snaps (scroll, resize, focus).
  private glide = true
  private resize: ResizeObserver | null = null
  // A theme or reduced-motion change flips the root switch without an editor event.
  private readonly themeSwitch = new MutationObserver(() => this.schedule(false))

  constructor(private readonly view: EditorView) {
    this.caret.className = 'native-chat-smooth-caret'
    this.caret.setAttribute('aria-hidden', 'true')
    this.caret.hidden = true
    view.dom.addEventListener('scroll', this.jump, { passive: true })
    view.dom.addEventListener('focus', this.jump)
    view.dom.addEventListener('blur', this.jump)
    // Why: during IME composition the system caret marks the provisional text, so it takes over.
    view.dom.addEventListener('compositionstart', this.jump)
    view.dom.addEventListener('compositionend', this.jump)
    window.addEventListener('focus', this.jump)
    window.addEventListener('blur', this.jump)
    this.themeSwitch.observe(document.documentElement, { attributeFilter: [THEME_ATTRIBUTE] })
  }

  update(): void {
    this.schedule(true)
  }

  destroy(): void {
    cancelAnimationFrame(this.frame)
    this.resize?.disconnect()
    this.themeSwitch.disconnect()
    const { dom } = this.view
    dom.removeEventListener('scroll', this.jump)
    dom.removeEventListener('focus', this.jump)
    dom.removeEventListener('blur', this.jump)
    dom.removeEventListener('compositionstart', this.jump)
    dom.removeEventListener('compositionend', this.jump)
    window.removeEventListener('focus', this.jump)
    window.removeEventListener('blur', this.jump)
    dom.removeAttribute(ACTIVE_ATTRIBUTE)
    this.caret.remove()
  }

  private readonly jump = (): void => this.schedule(false)

  // One measure per frame; a snap in the same frame wins. Without the theme it costs nothing.
  private schedule(glide: boolean): void {
    if (
      this.frame === 0 &&
      !this.placed &&
      !document.documentElement.hasAttribute(THEME_ATTRIBUTE)
    ) {
      return
    }
    this.glide = this.frame === 0 ? glide : this.glide && glide
    if (this.frame === 0) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0
        this.measure()
      })
    }
  }

  private shows(): boolean {
    const { view } = this
    return (
      document.documentElement.hasAttribute(THEME_ATTRIBUTE) &&
      view.editable &&
      !view.composing &&
      view.state.selection.empty &&
      view.hasFocus() &&
      document.hasFocus() &&
      view.dom.closest('.native-chat-composer-card') !== null
    )
  }

  private measure(): void {
    const { view, caret } = this
    const host = view.dom.parentElement
    const show = host !== null && this.shows()
    view.dom.toggleAttribute(ACTIVE_ATTRIBUTE, show)
    if (!show) {
      caret.hidden = true
      this.placed = false
      return
    }
    if (caret.parentElement !== host) {
      host.appendChild(caret)
    }
    if (this.resize === null) {
      this.resize = new ResizeObserver(this.jump)
      this.resize.observe(view.dom)
    }
    const at = view.coordsAtPos(view.state.selection.head)
    const box = view.dom.getBoundingClientRect()
    // Scrolled out of the box: the system caret would be clipped too.
    if (at.bottom <= box.top || at.top >= box.bottom) {
      caret.hidden = true
      this.placed = false
      return
    }
    caret.hidden = false
    const origin = (caret.offsetParent ?? host).getBoundingClientRect()
    // Drawn outside the editor's scroll box, so clip a half-scrolled line to it by hand.
    const top = Math.max(at.top, box.top)
    const bottom = Math.min(at.bottom, box.bottom)
    caret.toggleAttribute('data-glide', this.placed && this.glide)
    caret.style.height = `${bottom - top}px`
    caret.style.transform = `translate(${at.left - origin.left}px, ${top - origin.top}px)`
    // Swapping between two identical keyframes restarts the blink, so a moving caret stays solid.
    this.blinkPhase = !this.blinkPhase
    caret.toggleAttribute('data-blink-alt', this.blinkPhase)
    this.placed = true
  }
}

/** Draws the composer caret as an element that glides to each new position, once per move (a CSS
 *  transition, no running loop). Inert unless the app theme's `composer.caret.style` is `smooth`. */
export const NativeChatSmoothCaret = Extension.create({
  name: 'nativeChatSmoothCaret',
  addProseMirrorPlugins() {
    return [new Plugin({ view: (view) => new SmoothCaretView(view) })]
  }
})
