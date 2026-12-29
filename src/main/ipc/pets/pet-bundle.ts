import type { SpriteAnimation } from '#shared/pets/pet-types'
import {
  CODEX_PET_ANIMATIONS,
  CODEX_PET_DEFAULT_ANIMATION,
  CODEX_PET_DEFAULT_FPS,
  CODEX_PET_FRAME,
  CODEX_PET_SPRITESHEET_PATH,
  codexAnimationsAtUniformFps
} from '#shared/pets/codex-pet-sprite-defaults'

export type PetManifestLike = {
  id?: string
  displayName?: string
  description?: string
  spritesheetPath?: string
  frame?: {
    width: number
    height: number
  }
  fps?: number
  defaultAnimation?: string
  animations?: Record<string, SpriteAnimation>
}

export type ResolvedPetManifest<T extends PetManifestLike = PetManifestLike> = T &
  PetManifestLike & {
    spritesheetPath: string
  }

function isCodexPetSpritePath(spritesheetPath: string | undefined): boolean {
  return spritesheetPath === undefined || /(^|[/\\])spritesheet\.webp$/i.test(spritesheetPath)
}

export function applyCodexPetDefaults<T extends PetManifestLike>(
  manifest: T
): ResolvedPetManifest<T> {
  const shouldApplyCodexLayout =
    isCodexPetSpritePath(manifest.spritesheetPath) &&
    manifest.frame === undefined &&
    manifest.animations === undefined

  if (!shouldApplyCodexLayout) {
    return {
      ...manifest,
      spritesheetPath: manifest.spritesheetPath ?? CODEX_PET_SPRITESHEET_PATH
    } as ResolvedPetManifest<T>
  }

  return {
    ...manifest,
    spritesheetPath: manifest.spritesheetPath ?? CODEX_PET_SPRITESHEET_PATH,
    frame: manifest.frame ?? CODEX_PET_FRAME,
    fps: manifest.fps ?? CODEX_PET_DEFAULT_FPS,
    defaultAnimation: manifest.defaultAnimation ?? CODEX_PET_DEFAULT_ANIMATION,
    // Explicit fps overrides Codex timing with uniform durations and avoids legacy retiming.
    animations:
      manifest.animations ??
      (manifest.fps === undefined
        ? CODEX_PET_ANIMATIONS
        : codexAnimationsAtUniformFps(manifest.fps))
  }
}
