import { describe, expect, it } from 'vitest'
import {
  PET_PERCH_PAUSE_MS,
  PET_PERCH_WALK_SPEED_PX_PER_S,
  advancePetPerchWalk,
  composerStackPerchEdge,
  petPerchPosition,
  petPerchWalkAnimation,
  shouldPetPerchWalk,
  type PetPerchWalkGate
} from './pet-composer-perch'

const rect = { left: 100, top: 500, width: 400 }

describe('petPerchPosition', () => {
  const size = 80
  const sprite = { width: 40, height: 60 }
  // The overlay always right-aligns and vertically centres the sprite, perched or not.
  const spriteBoxAt = (t: number) => {
    const overlay = petPerchPosition(rect, size, sprite, t)
    return {
      left: overlay.x + size - sprite.width,
      top: overlay.y + (size - sprite.height) / 2
    }
  }

  it('stands the sprite on the top edge and keeps it inside the composer width', () => {
    for (const t of [0, 0.5, 1]) {
      expect(spriteBoxAt(t).top + sprite.height).toBe(rect.top)
    }
    expect(spriteBoxAt(0).left).toBe(rect.left)
    expect(spriteBoxAt(1).left + sprite.width).toBe(rect.left + rect.width)
    expect(spriteBoxAt(2)).toEqual(spriteBoxAt(1))
    expect(spriteBoxAt(-1)).toEqual(spriteBoxAt(0))
  })

  it('pins a sprite wider than the composer to its left edge and below the viewport top', () => {
    const narrow = { left: 10, top: 30, width: 30 }
    const overlay = petPerchPosition(narrow, size, sprite, 1)
    expect(overlay.x + size - sprite.width).toBe(10)
    expect(overlay.y + (size - sprite.height) / 2).toBe(0)
  })
})

describe('composerStackPerchEdge', () => {
  const column = { left: 40, top: 600, width: 500, height: 120 }

  it('stands on the composer column when no tray rows show', () => {
    expect(composerStackPerchEdge(column, null, null)).toEqual({ left: 40, top: 600, width: 500 })
    expect(
      composerStackPerchEdge(column, { left: 40, top: 600, width: 500, height: 0 }, null)
    ).toEqual({
      left: 40,
      top: 600,
      width: 500
    })
  })

  it('stands on the tray rows above the composer when they show', () => {
    expect(
      composerStackPerchEdge(column, { left: 40, top: 480, width: 500, height: 120 }, null)
    ).toEqual({
      left: 40,
      top: 480,
      width: 500
    })
  })

  it('has no edge while a scrolled dock hides it, and has it again once the dock shows it', () => {
    const dock = { left: 0, top: 560, width: 600, height: 200 }
    const scrolledPast = { ...column, top: 520 }
    expect(composerStackPerchEdge(scrolledPast, null, dock)).toBeNull()
    expect(composerStackPerchEdge(column, null, dock)).toEqual({ left: 40, top: 600, width: 500 })
  })

  it('has no edge while the composer is not laid out', () => {
    expect(composerStackPerchEdge({ left: 0, top: 0, width: 0, height: 0 }, null, null)).toBeNull()
  })
})

describe('advancePetPerchWalk', () => {
  it('rests, walks to the far end at a fixed speed, then rests again', () => {
    const track = 280
    const resting = { t: 1, target: null, pauseLeftMs: PET_PERCH_PAUSE_MS }
    const stillResting = advancePetPerchWalk(resting, PET_PERCH_PAUSE_MS - 1, track)
    expect(stillResting.target).toBeNull()

    const started = advancePetPerchWalk(stillResting, 1, track)
    expect(started).toEqual({ t: 1, target: 0, pauseLeftMs: 0 })
    expect(petPerchWalkAnimation(started)).toBe('running-left')

    const oneSecond = advancePetPerchWalk(started, 1000, track)
    expect(oneSecond.t).toBeCloseTo(1 - PET_PERCH_WALK_SPEED_PX_PER_S / track)

    const arrived = advancePetPerchWalk(oneSecond, 60_000, track)
    expect(arrived).toEqual({ t: 0, target: null, pauseLeftMs: PET_PERCH_PAUSE_MS })
    expect(petPerchWalkAnimation(arrived)).toBeNull()

    const turned = advancePetPerchWalk(arrived, PET_PERCH_PAUSE_MS, track)
    expect(turned.target).toBe(1)
    expect(petPerchWalkAnimation(turned)).toBe('running-right')
  })

  it('does not move on a composer with no room to walk', () => {
    const walk = { t: 0.5, target: 1, pauseLeftMs: 0 }
    expect(advancePetPerchWalk(walk, 1000, 0)).toBe(walk)
  })
})

describe('shouldPetPerchWalk', () => {
  const walkable: PetPerchWalkGate = {
    baseAnimation: 'idle',
    dragging: false,
    hovering: false,
    documentVisible: true,
    windowActive: true,
    reducedMotion: false,
    trackPx: 200
  }

  it('walks only when idle, undisturbed, shown, focused, with motion and room', () => {
    expect(shouldPetPerchWalk(walkable)).toBe(true)
    const blockers: Partial<PetPerchWalkGate>[] = [
      { baseAnimation: 'running' },
      { baseAnimation: 'waiting' },
      { baseAnimation: 'review' },
      { dragging: true },
      { hovering: true },
      { documentVisible: false },
      { windowActive: false },
      { reducedMotion: true },
      { trackPx: 0 }
    ]
    for (const blocker of blockers) {
      expect(shouldPetPerchWalk({ ...walkable, ...blocker })).toBe(false)
    }
  })
})
