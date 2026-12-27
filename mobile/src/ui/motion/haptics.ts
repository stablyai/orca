import {
  triggerError,
  triggerMediumImpact,
  triggerSnap,
  triggerStep,
  triggerSuccess,
  triggerWarning
} from '../../platform/haptics/haptics'

/**
 * The Paper Motion board's haptics map, one entry per event. One haptic per commit, in the same
 * frame as the visual; never on taps, navigation, scrolling, typing or tabs.
 *
 * On the page the bridge only knows the older kinds until it gains new ones: step and snap play
 * the nearest of them (Android's old constants), and needsCaution is silent on every platform.
 */
export const haptics = {
  /** Picker detent, segmented, slider step. */
  discreteStep: () => triggerStep(),
  /** Many steps in quick succession. */
  discreteStepRapid: () => triggerStep(true),
  /** Detent catch, reorder commit, refresh threshold. */
  snapOrCommit: () => triggerSnap(),
  /** A destructive action fires. Sparingly. */
  heavyLanding: () => triggerMediumImpact(),
  /** Connect, publish, payment. */
  significantSuccess: () => triggerSuccess(),
  failedOrBlocked: () => triggerError(),
  /** Non-fatal. Android has no equivalent, so it is silent there. */
  needsCaution: () => triggerWarning()
} as const
