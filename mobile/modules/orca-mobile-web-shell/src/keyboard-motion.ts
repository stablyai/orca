import { requireOptionalNativeModule } from 'expo-modules-core'

/** The keyboard's move: how long all of it takes, and when it began on the phone's clock. */
export type KeyboardMove = { ms: number; startedAt: number }

// Android only. Null when it has not moved lately, when the phone cannot say, and from a binary built
// before the function existed.
export function lastKeyboardMove(): KeyboardMove | null {
  const shell = requireOptionalNativeModule<{
    keyboardMotion?: () => { ms: number; passedMs: number } | null
  }>('OrcaMobileWebShell')
  const motion = shell?.keyboardMotion?.()
  return motion ? { ms: motion.ms, startedAt: Date.now() - motion.passedMs } : null
}
