let supported = false

/** False on stock Electron and in web clients. */
export function isAnimationOffloadSupported(): boolean {
  return supported
}

/** Lets styles avoid repainting loops while others run without the renderer (see text-shimmer.css). */
export function markDocumentAnimationOffload(): void {
  void window.api?.app
    ?.getAnimationOffloadStatus?.()
    .then(({ state }) => {
      supported = state !== 'unsupported'
      document.documentElement.toggleAttribute('data-animation-offload', state === 'active')
    })
    .catch(() => {})
}
