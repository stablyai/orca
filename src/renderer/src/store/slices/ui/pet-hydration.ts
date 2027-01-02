import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  isPetBobMode,
  PET_BOB_MODE_DEFAULT,
  PET_SIZE_DEFAULT,
  PET_SIZE_MAX,
  PET_SIZE_MIN
} from '#shared/pets/pet-types'
import { DEFAULT_PET_ID, isBundledPetId } from './pet-model-ids'
import type { UISlice } from './ui-slice-contract'
import { clampPetSize } from './ui-slice-hydration-sanitizers'

/** Reads pre-rename sidekick* keys as fallbacks only, so new pet* writes win after an upgrade. */
export function hydratePet(
  ui: PersistedUIState
): Pick<
  UISlice,
  'petVisible' | 'petSize' | 'petOutsideWindow' | 'petBobMode' | 'customPets' | 'petId'
> {
  const customPets = Array.isArray(ui.customPets)
    ? ui.customPets
    : Array.isArray(ui.customSidekicks)
      ? ui.customSidekicks
      : []
  const petId = ui.petId ?? ui.sidekickId
  const known =
    typeof petId === 'string' && (isBundledPetId(petId) || customPets.some((m) => m.id === petId))
  return {
    // Why: default true so existing users see the pet on first enabling the flag; only an explicit Hide persists false.
    petVisible: ui.petVisible ?? ui.sidekickVisible ?? true,
    petSize: clampPetSize(ui.petSize ?? ui.sidekickSize ?? PET_SIZE_DEFAULT, {
      min: PET_SIZE_MIN,
      max: PET_SIZE_MAX,
      fallback: PET_SIZE_DEFAULT
    }),
    petOutsideWindow: ui.petOutsideWindow === true,
    petBobMode: isPetBobMode(ui.petBobMode) ? ui.petBobMode : PET_BOB_MODE_DEFAULT,
    customPets,
    // Why: an unknown id (e.g. a custom pet removed elsewhere) falls back so the overlay still renders.
    petId: known ? petId : DEFAULT_PET_ID
  }
}
