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
 * never the only feedback. Prefer `useMobilePendingControl` / `MobilePendingButton` (they tick at
 * the start) over hand calls.
 */

export function triggerMediumImpact(): void {
  if (Platform.OS === 'android') {
    // Use Android HapticFeedbackConstants without VIBRATE permission; impactAsync’s Vibrator API is unreliable for feedback.
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press).catch(() => {})
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {})
  }
}

export function triggerSelection(): void {
  if (Platform.OS === 'android') {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Gesture_Start).catch(() => {})
  } else {
    void Haptics.selectionAsync().catch(() => {})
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
