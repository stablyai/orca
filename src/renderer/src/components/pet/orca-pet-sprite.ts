import type { CustomPetSprite } from '../../../../shared/pets/codex-pet-sprite-defaults'

function uniform(frames: number, ms: number): number[] {
  return Array.from({ length: frames }, () => ms)
}

// Grid of resources/orca.webp: 12 columns x 9 rows of 192x208 frames, from orca-pet-orca's pet.json at half scale.
export const ORCA_PET_SPRITE: CustomPetSprite = {
  frameWidth: 192,
  frameHeight: 208,
  columns: 12,
  rows: 9,
  sheetWidth: 2304,
  sheetHeight: 1872,
  fps: 10,
  defaultAnimation: 'idle',
  animations: {
    idle: {
      row: 0,
      frames: 12,
      frameDurationsMs: [2200, 220, 200, 150, 150, 150, 160, 170, 200, 400, 600, 900]
    },
    'running-right': { row: 1, frames: 8, frameDurationsMs: uniform(8, 90) },
    'running-left': { row: 2, frames: 8, frameDurationsMs: uniform(8, 90) },
    waving: { row: 3, frames: 8, frameDurationsMs: uniform(8, 110) },
    jumping: { row: 4, frames: 8, frameDurationsMs: [140, 100, 100, 120, 120, 100, 100, 180] },
    failed: { row: 5, frames: 12, frameDurationsMs: uniform(12, 150) },
    waiting: {
      row: 6,
      frames: 12,
      frameDurationsMs: [160, 170, 190, 420, 190, 170, 160, 170, 190, 420, 190, 170]
    },
    running: { row: 7, frames: 10, frameDurationsMs: uniform(10, 95) },
    review: {
      row: 8,
      frames: 12,
      frameDurationsMs: [900, 450, 150, 110, 100, 110, 150, 110, 100, 120, 170, 320]
    }
  }
}
