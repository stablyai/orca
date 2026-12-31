import { Platform } from 'react-native'
import * as Haptics from 'expo-haptics'

/**
 * The app's one haptic map. Pick the kind by the event's role, never by how big it feels:
 *
 * | role | kind | events |
 * |---|---|---|
 * | pick / toggle | selection | switch, segmented, radio/checkbox, picker row, slider step, reorder slot, session tab switch (user's own), folder expand, ask option pick |
 * | send starts | selection | every host write when it actually starts (chat send/stop/answer/permission, git workflow, stage, PR writes, notes, file ops, resume/handoff, terminal create, workspace/PR create, pairing QR decode) |
 * | snap / commit | edgeBump | tabs sidebar commit, swipe-row threshold, reorder drop, dictation recording begins, scroll edge |
 * | long press / destructive confirm | mediumImpact | every long-press menu, reorder pickup, delete/discard confirm press |
 * | failure / refusal | error | every failure, incl. pairing, diff send, name sheet, copy failure |
 * | outcome | success | only PR create, PR merge, workspace/folder create, pairing complete |
 * | silent | — | copy, tap-opened menus, sheet drag-dismiss, side panel, Home tab bar, success of other writes, dictation auto-stop |
 *
 * Rules: same frame as the visual (fire before the await, not after); one per semantic event;
 * never the only feedback. Prefer the parts that do it over hand calls: `MobilePendingButton`,
 * `SheetHeader` and `useMobilePendingControl` tick as a send starts, `failToast` buzzes a failure.
 */

// Shared parts and callers can both report one event; it buzzes once.
const SAME_EVENT_MS = 100
let buzzedAt = -Infinity
let failedAt = -Infinity

// A destructive confirm often starts a send that ticks in the same press; the press buzzes once.
let pressBuzzed = false

export function triggerMediumImpact(): void {
  buzzedAt = Date.now()
  pressBuzzed = true
  queueMicrotask(() => {
    pressBuzzed = false
  })
  if (Platform.OS === 'android') {
    // Use Android HapticFeedbackConstants without VIBRATE permission; impactAsync’s Vibrator API is unreliable for feedback.
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press).catch(() => {})
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {})
  }
}

export function triggerSelection(): void {
  if (pressBuzzed) {
    return
  }
  buzzedAt = Date.now()
  if (Platform.OS === 'android') {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Gesture_Start).catch(() => {})
  } else {
    void Haptics.selectionAsync().catch(() => {})
  }
}

/** A send starts; silent when the press that started it has just buzzed. */
export function triggerStart(): void {
  if (Date.now() - buzzedAt >= SAME_EVENT_MS) {
    triggerSelection()
  }
}

export function triggerSuccess(): void {
  if (Platform.OS === 'android') {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm).catch(() => {})
  } else {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
  }
}

export function triggerError(): void {
  const now = Date.now()
  if (now - failedAt < SAME_EVENT_MS) {
    return
  }
  failedAt = now
  if (Platform.OS === 'android') {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Reject).catch(() => {})
  } else {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {})
  }
}

export function triggerEdgeBump(): void {
  if (Platform.OS === 'android') {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Clock_Tick).catch(() => {})
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
  }
}

// The foundation's haptics map (ui/motion/haptics.ts) names its own Android constants.

// Segment ticks arrived in API 34; expo-haptics rejects them below that, so older phones get Clock_Tick.
const SEGMENT_TICK_MIN_API = 34

export function triggerStep(rapid = false): void {
  if (Platform.OS === 'android') {
    const tick =
      Number(Platform.Version) < SEGMENT_TICK_MIN_API
        ? Haptics.AndroidHaptics.Clock_Tick
        : rapid
          ? Haptics.AndroidHaptics.Segment_Frequent_Tick
          : Haptics.AndroidHaptics.Segment_Tick
    void Haptics.performAndroidHapticsAsync(tick).catch(() => {})
  } else {
    void Haptics.selectionAsync().catch(() => {})
  }
}

export function triggerSnap(): void {
  if (Platform.OS === 'android') {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Gesture_End).catch(() => {})
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
  }
}

// Android has no warning constant, so it stays silent there.
export function triggerWarning(): void {
  if (Platform.OS !== 'android') {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {})
  }
}
