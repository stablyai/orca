import { requireOptionalNativeModule } from 'expo-modules-core'

// Android only: how long the keyboard's current move still takes. 0 when it does not move, when the
// phone cannot say, and from a binary built before the function existed.
export function remainingKeyboardMotionMs(): number {
  const shell = requireOptionalNativeModule<{ remainingKeyboardMotionMs?: () => number }>(
    'OrcaMobileWebShell'
  )
  return shell?.remainingKeyboardMotionMs?.() ?? 0
}
