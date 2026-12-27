import type { NativeChatMediaNote } from './native-chat-media-notes'

/** A note's number as laid out: its middle, its width, and the spot it is about. */
export type NativeChatNoteBadge = {
  id: string
  x: number
  y: number
  width: number
  spot: { x: number; y: number }
  /** Pushed aside by its neighbors, so it needs a line back to its spot. */
  moved: boolean
}

export const NATIVE_CHAT_NOTE_BADGE_HEIGHT = 20
const badgeWidth = (number: number): number => (number > 99 ? 32 : number > 9 ? 24 : 20)
const ROUNDS = 60

/** Places every number so none covers another: a pin's above right of its tip, a box's on its
 *  corner, and those that would touch pushed apart. The same for the viewer and the picture the
 *  agent gets, where `unit` scales the numbers. None goes further than `overhang` past the edge of
 *  the picture: about as far as one at the very edge does by itself, so it stays in the window. */
export function layOutNativeChatNoteBadges(
  notes: readonly Pick<NativeChatMediaNote, 'id' | 'number' | 'mark'>[],
  size: { width: number; height: number },
  { unit = 1, overhang = NATIVE_CHAT_NOTE_BADGE_HEIGHT + 4 } = {}
): NativeChatNoteBadge[] {
  const half = (NATIVE_CHAT_NOTE_BADGE_HEIGHT / 2 + 1) * unit
  const keepInside = (badge: NativeChatNoteBadge): void => {
    // Across a picture too thin for a number, its middle.
    const across = Math.min(badge.width / 2 + unit - overhang, size.width / 2)
    const down = Math.min(half - overhang, size.height / 2)
    badge.x = Math.max(across, Math.min(size.width - across, badge.x))
    badge.y = Math.max(down, Math.min(size.height - down, badge.y))
  }
  const badges = notes.map(({ id, number, mark }) => {
    const spot = { x: mark.x * size.width, y: mark.y * size.height }
    const width = badgeWidth(number) * unit
    const pin = mark.kind === 'pin'
    const x = spot.x + 2 * unit + (pin ? width / 2 : 0)
    const badge = { id, x, y: spot.y + (pin ? -14 : 2) * unit, width, spot, moved: false }
    keepInside(badge)
    return badge
  })
  const homes = badges.map(({ x, y }) => ({ x, y }))
  for (let round = 0, touching = true; touching && round < ROUNDS; round += 1) {
    touching = false
    for (let index = 0; index < badges.length; index += 1) {
      const a = badges[index]!
      for (let next = index + 1; next < badges.length; next += 1) {
        const b = badges[next]!
        const roomX = (a.width + b.width) / 2 + 2 * unit
        const roomY = (NATIVE_CHAT_NOTE_BADGE_HEIGHT + 2) * unit
        const dx = (b.x - a.x) / roomX
        const dy = (b.y - a.y) / roomY
        const distance = Math.hypot(dx, dy)
        if (distance < 0.99) {
          touching = true
          // Numbers on one very spot have no direction of their own: each pair takes another.
          const angle = distance < 0.01 ? index + (next - index - 1) * 2.4 : Math.atan2(dy, dx)
          const push = (1 - distance) / 2
          a.x -= Math.cos(angle) * push * roomX
          a.y -= Math.sin(angle) * push * roomY
          b.x += Math.cos(angle) * push * roomX
          b.y += Math.sin(angle) * push * roomY
          keepInside(a)
          keepInside(b)
        }
      }
    }
  }
  return badges.map((badge, index) => {
    const home = homes[index]!
    return { ...badge, moved: Math.hypot(badge.x - home.x, badge.y - home.y) > 3 * unit }
  })
}
