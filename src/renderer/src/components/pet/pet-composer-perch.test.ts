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
  it('stands the pet on the top edge and keeps it inside the composer width', () => {
    expect(petPerchPosition(rect, 80, 0)).toEqual({ x: 100, y: 420 })
    expect(petPerchPosition(rect, 80, 1)).toEqual({ x: 420, y: 420 })
    expect(petPerchPosition(rect, 80, 2)).toEqual({ x: 420, y: 420 })
    expect(petPerchPosition(rect, 80, -1)).toEqual({ x: 100, y: 420 })
  })

  it('pins a pet wider than the composer to its left edge and below the viewport top', () => {
    expect(petPerchPosition({ left: 10, top: 30, width: 50 }, 80, 1)).toEqual({ x: 10, y: 0 })
  })
})

describe('composerStackPerchEdge', () => {
  const column = { left: 40, top: 600, width: 500, height: 120 }

  it('stands on the composer column when no tray rows show', () => {
    expect(composerStackPerchEdge(column, null)).toEqual({ left: 40, top: 600, width: 500 })
    expect(composerStackPerchEdge(column, { left: 40, top: 600, width: 500, height: 0 })).toEqual({
      left: 40,
      top: 600,
      width: 500
    })
  })

  it('stands on the tray rows above the composer when they show', () => {
    expect(composerStackPerchEdge(column, { left: 40, top: 480, width: 500, height: 120 })).toEqual(
      {
        left: 40,
        top: 480,
        width: 500
      }
    )
  })

  it('has no edge while the composer is not laid out', () => {
    expect(composerStackPerchEdge({ left: 0, top: 0, width: 0, height: 0 }, null)).toBeNull()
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
