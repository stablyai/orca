const DIALOG_OVERLAY = '[data-slot="dialog-overlay"]'
export const WINDOW_DIALOG_OVERLAY = `body > ${DIALOG_OVERLAY}`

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
        if (node instanceof Element && node.matches(DIALOG_OVERLAY)) {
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
