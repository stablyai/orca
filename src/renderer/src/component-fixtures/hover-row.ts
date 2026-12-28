/** Rests the pointer on the first match until its hover card shows. */
export async function hoverRow(frame: HTMLElement, selector: string): Promise<void> {
  // No runtime is paired to answer the card's review read.
  Reflect.set(window.api, 'hostedReview', { forBranch: async () => null })
  frame.querySelector(selector)?.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      pointerType: 'mouse',
      // A card ignores a pointer that has not moved since the last shot.
      clientX: performance.now()
    })
  )
  for (let waited = 0; waited < 8000; waited += 100) {
    if (document.querySelector('[data-slot="hover-card-content"]')) {
      break
    }
    await new Promise((resolve) => window.setTimeout(resolve, 100))
  }
  await new Promise((resolve) => window.setTimeout(resolve, 300))
}
