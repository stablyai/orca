// Where residents are drawn over time: walking between desk, amenity and stroll spots is the only
// motion carried across frames, and none of it survives the office being hidden.
import type { HotelAmenityKind } from '../model/hotel-office-layout'

const WALK_MS = 1600
const RESUME_SETTLE_MS = 1000

/** `stroll`: an idle resident with no amenity seat, standing in its own station's walking room. */
export type HotelPlacement = { x: number; y: number; at: 'desk' | 'stroll' | HotelAmenityKind }

type Motion = { from: HotelPlacement; to: HotelPlacement; startedAt: number }

/** Where residents are drawn; walking between desk, amenity and stroll spots is the only motion carried over. */
export class HotelMotion {
  private motions = new Map<string, Motion>()
  private settleUntil = 0

  /** Forget everything in flight: on return the office shows where everyone is now, and changes
   *  that arrive with the return are placed, not walked, so nothing that happened while away replays. */
  reset(now: number): void {
    this.motions.clear()
    this.settleUntil = now + RESUME_SETTLE_MS
  }

  place(
    key: string,
    target: HotelPlacement,
    now: number,
    animate: boolean
  ): { x: number; y: number; walking: boolean; at: HotelPlacement['at'] } {
    const current = this.motions.get(key)
    if (!current || !animate || now < this.settleUntil) {
      this.motions.set(key, { from: target, to: target, startedAt: now - WALK_MS })
      return { ...target, walking: false }
    }
    if (current.to.x !== target.x || current.to.y !== target.y) {
      const progress = Math.min(1, (now - current.startedAt) / WALK_MS)
      const from = {
        x: current.from.x + (current.to.x - current.from.x) * progress,
        y: current.from.y + (current.to.y - current.from.y) * progress,
        at: current.to.at
      }
      this.motions.set(key, { from, to: target, startedAt: now })
      return { ...from, walking: true }
    }
    const progress = Math.min(1, (now - current.startedAt) / WALK_MS)
    if (progress >= 1) {
      return { ...target, walking: false }
    }
    return {
      x: current.from.x + (target.x - current.from.x) * progress,
      y: current.from.y + (target.y - current.from.y) * progress,
      at: target.at,
      walking: true
    }
  }

  isMoving(now: number): boolean {
    for (const motion of this.motions.values()) {
      if (
        now - motion.startedAt < WALK_MS &&
        (motion.from.x !== motion.to.x || motion.from.y !== motion.to.y)
      ) {
        return true
      }
    }
    return false
  }

  prune(keys: ReadonlySet<string>): void {
    for (const key of this.motions.keys()) {
      if (!keys.has(key)) {
        this.motions.delete(key)
      }
    }
  }
}
