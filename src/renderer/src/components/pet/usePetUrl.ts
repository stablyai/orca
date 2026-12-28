import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useResolvedPet, type ResolvedPet } from './use-resolved-pet'

export function usePetUrl(): ResolvedPet {
  const petId = useAppStoreKey('petId')
  const customPets = useAppStoreKey('customPets')
  return useResolvedPet(
    petId,
    customPets.find((pet) => pet.id === petId)
  )
}
