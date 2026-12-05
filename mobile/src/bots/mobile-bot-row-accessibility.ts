import type React from 'react'
import type { AccessibilityActionEvent, AccessibilityActionInfo, Pressable } from 'react-native'

export type MobileBotAccessibilityAction = {
  label: string
  run: () => void
  expanded: boolean
}

/** Keeps a row's own screen-reader action alongside those supplied by its parent. */
export function mobileBotAccessibilityProps(
  action: MobileBotAccessibilityAction | undefined,
  {
    actions,
    onAction
  }: {
    actions: readonly AccessibilityActionInfo[] | undefined
    onAction: ((event: AccessibilityActionEvent) => void) | undefined
  }
): Pick<
  React.ComponentProps<typeof Pressable>,
  'accessibilityActions' | 'onAccessibilityAction' | 'accessibilityState'
> {
  return {
    accessibilityActions: action
      ? [{ name: 'rowAction', label: action.label }, ...(actions ?? [])]
      : actions,
    onAccessibilityAction: action
      ? (event) => {
          if (event.nativeEvent.actionName === 'rowAction') {
            action.run()
          } else {
            onAction?.(event)
          }
        }
      : onAction,
    accessibilityState: action ? { expanded: action.expanded } : undefined
  }
}
