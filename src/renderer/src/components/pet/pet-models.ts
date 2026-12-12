import claudeUrl from '../../../../../resources/claude.webp?url'
import opencodeUrl from '../../../../../resources/opencode.webp?url'
import gremlinUrl from '../../../../../resources/gremlin.webp?url'
import orcaUrl from '../../../../../resources/orca.webp?url'
import { translate } from '@/i18n/i18n'
import type { CustomPetSprite } from '../../../../shared/pets/codex-pet-sprite-defaults'
import { ORCA_PET_SPRITE } from './orca-pet-sprite'
import {
  DEFAULT_PET_ID,
  GREMLIN_PET_ID,
  OPENCODE_PET_ID,
  ORCA_PET_ID,
  isBundledPetId,
  type BundledPetId
} from './pet-model-ids'

export {
  DEFAULT_PET_ID,
  GREMLIN_PET_ID,
  OPENCODE_PET_ID,
  ORCA_PET_ID,
  isBundledPetId,
  type BundledPetId
}

export type BundledPet = {
  id: BundledPetId
  label: string
  url: string
  /** Sprite sheet grid with per-state animations; absent means `url` is a single looping animation. */
  sprite?: CustomPetSprite
}

export const BUNDLED_PETS: readonly BundledPet[] = [
  {
    id: DEFAULT_PET_ID,
    get label() {
      return translate('auto.components.pet.pet.models.2528586aa7', 'Claudino')
    },
    url: claudeUrl
  },
  {
    id: OPENCODE_PET_ID,
    get label() {
      return translate('auto.components.pet.pet.models.a84d5677ff', 'OpenCode')
    },
    url: opencodeUrl
  },
  {
    id: GREMLIN_PET_ID,
    get label() {
      return translate('auto.components.pet.pet.models.7433516faf', 'Gremlin')
    },
    url: gremlinUrl
  },
  {
    id: ORCA_PET_ID,
    get label() {
      return translate('auto.components.pet.pet.models.d321117fed', 'Orca')
    },
    url: orcaUrl,
    sprite: ORCA_PET_SPRITE
  }
] as const

export const BUNDLED_PET: BundledPet = BUNDLED_PETS[0]

export function findBundledPet(id: string | undefined): BundledPet | undefined {
  return BUNDLED_PETS.find((s) => s.id === id)
}
