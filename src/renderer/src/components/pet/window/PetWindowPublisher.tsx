import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePetAgentBaseAnimation } from '../use-pet-agent-base-animation'

/** Keeps the pet's own window showing what this Orca window knows; unmounting takes the pet down. */
export function PetWindowPublisher(): null {
  const petId = useAppStoreKey('petId')
  const customPet = useAppStoreKey(
    'customPets',
    (pets) => pets.find((pet) => pet.id === petId) ?? null
  )
  const size = useAppStoreKey('petSize')
  const bobMode = useAppStoreKey('petBobMode')
  const baseAnimation = usePetAgentBaseAnimation()

  useEffect(() => {
    window.api.petWindow
      .present({ petId, customPet, size, baseAnimation, bobMode })
      .catch((error: unknown) => console.warn('[pet-window] publish failed', error))
  }, [petId, customPet, size, baseAnimation, bobMode])

  useEffect(() => {
    const stop = window.api.petWindow.onAction((action) => {
      if (action === 'hide') {
        appStoreActions.setPetVisible(false)
      } else {
        appStoreActions.setPetOutsideWindow(false)
      }
    })
    return () => {
      stop()
      void window.api.petWindow.present(null)
    }
  }, [])
  return null
}
