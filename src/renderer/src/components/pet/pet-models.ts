import { translate } from '@/i18n/i18n'
import {
  DEFAULT_PET_ID,
  GREMLIN_PET_ID,
  OPENCODE_PET_ID,
  isBundledPetId,
  type BundledPetId
} from '@/store/slices/ui/pet-model-ids'
import { BUNDLED_PET_URLS } from './pet-model-urls'

export { DEFAULT_PET_ID, GREMLIN_PET_ID, OPENCODE_PET_ID, isBundledPetId, type BundledPetId }

export type BundledPet = {
  id: BundledPetId
  label: string
  url: string
}

export const BUNDLED_PETS: readonly BundledPet[] = [
  {
    id: DEFAULT_PET_ID,
    get label() {
      return translate('auto.components.pet.pet.models.2528586aa7', 'Claudino')
    },
    url: BUNDLED_PET_URLS[DEFAULT_PET_ID]
  },
  {
    id: OPENCODE_PET_ID,
    get label() {
      return translate('auto.components.pet.pet.models.a84d5677ff', 'OpenCode')
    },
    url: BUNDLED_PET_URLS[OPENCODE_PET_ID]
  },
  {
    id: GREMLIN_PET_ID,
    get label() {
      return translate('auto.components.pet.pet.models.7433516faf', 'Gremlin')
    },
    url: BUNDLED_PET_URLS[GREMLIN_PET_ID]
  }
] as const

export const BUNDLED_PET: BundledPet = BUNDLED_PETS[0]

export function findBundledPet(id: string | undefined): BundledPet | undefined {
  return BUNDLED_PETS.find((s) => s.id === id)
}
