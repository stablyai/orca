/** Lets styles avoid repainting loops while others run without the renderer (see text-shimmer.css). */
export function markDocumentAnimationOffload(): void {
  void window.api?.app
    ?.getAnimationOffloadStatus?.()
    .then(({ state }) => {
      document.documentElement.toggleAttribute('data-animation-offload', state === 'active')
    })
    .catch(() => {})
}
