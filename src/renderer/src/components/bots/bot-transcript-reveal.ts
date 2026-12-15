const reveals = new WeakMap<HTMLElement, Promise<unknown>>()

export function isBotTranscriptRevealing(scroller: HTMLElement): boolean {
  return reveals.has(scroller)
}

export function interruptBotTranscriptReveal(scroller: HTMLElement | null): void {
  if (scroller && reveals.delete(scroller)) {
    scroller.scrollTo({ top: scroller.scrollTop, behavior: 'instant' })
  }
}

export function trySmoothBotTranscriptReveal(scroller: HTMLElement, target: HTMLElement): boolean {
  // Chromium reports completion per jump. A scrollend can belong to an earlier scroll.
  const finished: unknown = target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  if (!(finished instanceof Promise)) {
    return false
  }
  reveals.set(scroller, finished)
  void finished.then((result) => {
    if (reveals.get(scroller) !== finished) {
      return
    }
    reveals.delete(scroller)
    // Rows drawn on the way can move the destination.
    if (result?.interrupted === false && scroller.contains(target)) {
      target.scrollIntoView({ block: 'center', behavior: 'instant' })
    }
  })
  return true
}
