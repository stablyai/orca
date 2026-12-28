import type { BridgeBackSwipe } from '../native-capabilities/bridge-back-swipe'

// The shell's streamed edge swipe: followers see each step, then a committed end goes Back as a `back` frame would.
export function createBridgeClientBackSwipe(pressBack: () => void) {
  const followers = new Set<(swipe: BridgeBackSwipe) => void>()
  return {
    accept: (swipe: BridgeBackSwipe) => {
      try {
        for (const follower of followers) {
          follower(swipe)
        }
      } finally {
        if (swipe.phase === 'end' && swipe.commit) {
          pressBack()
        }
      }
    },
    follow: (follower: (swipe: BridgeBackSwipe) => void) => {
      followers.add(follower)
      return () => {
        followers.delete(follower)
      }
    }
  }
}
