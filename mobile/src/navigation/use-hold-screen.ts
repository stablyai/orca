import { usePreventRemove } from 'expo-router'

/** Keeps this screen open while `held`, against Back and the swipe, and tells `onHeld` of each try; the result lets it go early. */
export function useHoldScreen(held: boolean, onHeld?: () => void): () => void {
  return usePreventRemove(held, onHeld)
}
