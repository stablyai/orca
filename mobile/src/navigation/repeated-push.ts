import { SECOND_TAP_MS } from '../components/motion/sheet-motion-values'

let last: { href: string; at: number } | null = null

/** The second tap of a double tap, on its way to a screen the first one is already opening. */
export function repeatsLastPush(href: string): boolean {
  const now = Date.now()
  if (last?.href === href && now - last.at < SECOND_TAP_MS) {
    return true
  }
  last = { href, at: now }
  return false
}

/** The last push opened nothing, so the next tap is a new try. */
export function forgetLastPush(): void {
  last = null
}
