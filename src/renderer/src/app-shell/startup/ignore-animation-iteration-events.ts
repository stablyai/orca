/**
 * React subscribes every root to `animationiteration`, and Chromium then wakes the page several
 * times per round of each looping animation, even one that otherwise runs without it. Nothing in Orca
 * uses the event. Call before the first root is created, as one listener is enough.
 */
export function ignoreAnimationIterationEvents(): void {
  const { addEventListener } = EventTarget.prototype
  Object.defineProperty(Node.prototype, 'addEventListener', {
    configurable: true,
    writable: true,
    value(this: Node, ...args: Parameters<typeof addEventListener>): void {
      if (args[0] !== 'animationiteration') {
        addEventListener.apply(this, args)
      }
    }
  })
}
