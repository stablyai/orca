import { usePreventRemove } from 'expo-router'

/** Keeps this screen open while `held`, against Back and the swipe; the result lets it go early. */
export function useHoldScreen(held: boolean): () => void {
  return usePreventRemove(held)
}
