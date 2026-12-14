import type { AccessibilityActionEvent } from 'react-native'

/** VoiceOver reads a bot's row as one element, so its inner controls are offered as the row's actions. */
export function mobileBotRowActions(
  fold: { label: string; run: () => void } | undefined,
  settingsLabel: string,
  onSettings: (() => void) | undefined
) {
  const actions = [
    ...(fold ? [{ name: 'rowAction', label: fold.label, run: fold.run }] : []),
    ...(onSettings ? [{ name: 'settings', label: settingsLabel, run: onSettings }] : [])
  ]
  if (actions.length === 0) {
    return {}
  }
  return {
    accessibilityActions: actions.map(({ name, label }) => ({ name, label })),
    onAccessibilityAction: (event: AccessibilityActionEvent) =>
      actions.find((action) => action.name === event.nativeEvent.actionName)?.run()
  }
}
