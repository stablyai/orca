import { useAppStore } from '@/store/index'

// One pulse each: the page itself ends a pulse, so a busy page blurs lengths and counts.
const HAPTICS = {
  picked: { duration: 35, strongMagnitude: 0, weakMagnitude: 0.7 },
  loaded: { duration: 60, strongMagnitude: 0.6, weakMagnitude: 0.2 },
  sent: { duration: 120, strongMagnitude: 0.5, weakMagnitude: 0.5 },
  refused: { duration: 300, strongMagnitude: 1, weakMagnitude: 0 },
  agentDone: { duration: 300, strongMagnitude: 0, weakMagnitude: 0.8 },
  agentAsks: { duration: 600, strongMagnitude: 1, weakMagnitude: 1 }
} as const

const STRENGTH = { off: 0, light: 0.5, strong: 1 } as const

export function findStandardGamepad(): Gamepad | null {
  return navigator.getGamepads().find((pad) => pad?.connected && pad.mapping === 'standard') ?? null
}

/** Call it only together with something on screen that says why. */
export function vibrateGamepad(haptic: keyof typeof HAPTICS): void {
  const strength = STRENGTH[useAppStore.getState().settings?.gamepadVibration ?? 'strong']
  if (strength === 0) {
    return
  }
  const { duration, strongMagnitude, weakMagnitude } = HAPTICS[haptic]
  findStandardGamepad()
    ?.vibrationActuator?.playEffect('dual-rumble', {
      duration,
      strongMagnitude: strongMagnitude * strength,
      weakMagnitude: weakMagnitude * strength
    })
    // Rejected for a controller without motors and in a hidden window; there is nothing to feel then.
    .catch(() => {})
}
