import { MODAL_OVERLAY_SELECTOR } from '@/lib/overlay-interaction/body-overlay-attributes'

const WINDOW_DIALOG_OVERLAY = `body > ${MODAL_OVERLAY_SELECTOR}`

export function dialogOverlayStylesInPaintOrder(): CSSStyleDeclaration[] {
  const styles = Array.from(document.querySelectorAll(WINDOW_DIALOG_OVERLAY), (overlay) =>
    getComputedStyle(overlay)
  )
  // Stable sorting preserves DOM order at equal levels, including auto and zero.
  if (styles.length > 1) {
    styles.sort((a, b) => (Number(a.zIndex) || 0) - (Number(b.zIndex) || 0))
  }
  return styles
}

function isRunningFiniteAnimation(animation: Animation): boolean {
  return animation.playState === 'running' && animation.effect?.getTiming().iterations !== Infinity
}

// Radix mounts full-window scrims directly under body, outside the app root.
export function observeDialogOverlays(sync: () => void): () => void {
  let frame: number | undefined

  function syncFade(): void {
    frame = undefined
    sync()
    for (const overlay of document.querySelectorAll(WINDOW_DIALOG_OVERLAY)) {
      if (overlay.getAnimations().some(isRunningFiniteAnimation)) {
        frame = requestAnimationFrame(syncFade)
        return
      }
    }
  }

  // Radix starts the exit animation on the same node before removing it.
  function onAnimationStart({ target }: AnimationEvent): void {
    if (frame === undefined && target instanceof Element && target.matches(WINDOW_DIALOG_OVERLAY)) {
      frame = requestAnimationFrame(syncFade)
    }
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node instanceof Element && node.matches(MODAL_OVERLAY_SELECTOR)) {
          sync()
          return
        }
      }
    }
  })
  observer.observe(document.body, { childList: true })
  document.body.addEventListener('animationstart', onAnimationStart)
  if (document.querySelector(WINDOW_DIALOG_OVERLAY)) {
    syncFade()
  }

  return () => {
    observer.disconnect()
    document.body.removeEventListener('animationstart', onAnimationStart)
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
    }
  }
}
