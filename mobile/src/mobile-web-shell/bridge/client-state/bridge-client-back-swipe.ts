import type { BridgeBackSwipe } from '../native-capabilities/bridge-back-swipe'

// The shell's streamed edge swipe: followers see each step, then a committed end goes Back as a `back` frame would.
export function createBridgeClientBackSwipe(pressBack: () => void) {
  const followers = new Set<(swipe: BridgeBackSwipe) => void>()
  // Joined mid-swipe: that finger already moves, or left alone, what was there as it came in.
  const late = new Set<(swipe: BridgeBackSwipe) => void>()
  let swiping = false
  return {
    accept: (swipe: BridgeBackSwipe) => {
      swiping = swipe.phase === 'move'
      try {
        for (const follower of followers) {
          if (!late.has(follower)) {
            follower(swipe)
          }
        }
      } finally {
        if (swipe.phase === 'end') {
          late.clear()
          if (swipe.commit) {
            pressBack()
          }
        }
      }
    },
    /** The app went away and came back: the end of a swipe under way may never have come. */
    resumed: () => {
      swiping = false
      late.clear()
    },
    follow: (follower: (swipe: BridgeBackSwipe) => void) => {
      followers.add(follower)
      if (swiping) {
        late.add(follower)
      }
      return () => {
        followers.delete(follower)
        late.delete(follower)
      }
    }
  }
}
