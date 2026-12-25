import claudeUrl from '../../../../../resources/claude.webp?url'
import opencodeUrl from '../../../../../resources/opencode.webp?url'
import gremlinUrl from '../../../../../resources/gremlin.webp?url'
import {
  DEFAULT_PET_ID,
  GREMLIN_PET_ID,
  OPENCODE_PET_ID,
  type BundledPetId
} from '@/store/slices/ui/pet-model-ids'

// Kept apart from the translated labels so the pet's own window loads no language catalog.
export const BUNDLED_PET_URLS: Readonly<Record<BundledPetId, string>> = {
  [DEFAULT_PET_ID]: claudeUrl,
  [OPENCODE_PET_ID]: opencodeUrl,
  [GREMLIN_PET_ID]: gremlinUrl
}

export function bundledPetUrl(petId: string): string {
  return new Map(Object.entries(BUNDLED_PET_URLS)).get(petId) ?? BUNDLED_PET_URLS[DEFAULT_PET_ID]
}
