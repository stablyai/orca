import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PetOverlay } from './PetOverlay'
import { PetWindowPublisher } from './window/PetWindowPublisher'
import { usePetWindowSupported } from './window/use-pet-window-supported'

/** Draws the pet inside this window, or hands it to its own window when the user asked for that. */
export default function PetSurface(): React.JSX.Element | null {
  const outside = useAppStoreKey('petOutsideWindow')
  const supported = usePetWindowSupported()
  if (!outside || supported === false) {
    return <PetOverlay />
  }
  // Drawing nothing until support is known keeps the pet from flashing inside Orca at launch.
  return supported ? <PetWindowPublisher /> : null
}
