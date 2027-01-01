import { Platform, type HostInstance } from 'react-native'

type SetCovered = (covered: boolean) => void

/** How each button hides itself; one sharing a capsule hides the capsule, whose corner would show too. */
const coverable = new WeakMap<object, SetCovered>()

export function registerCoverable(button: HostInstance, setCovered: SetCovered): void {
  coverable.set(button, setCovered)
}

/** Hides the button a menu grows over, or shows it again as the menu shrinks back into it. */
export function setCoveredButton(button: HostInstance, covered: boolean): void {
  // Through the button's own state: the app does not reliably undo a style set on the view from outside.
  const setButtonCovered = coverable.get(button)
  if (setButtonCovered) {
    setButtonCovered(covered)
    return
  }
  const node: unknown = button
  // Platform first: the app has an HTMLElement of its own, without a style.
  if (Platform.OS === 'web' && node instanceof HTMLElement) {
    node.style.opacity = covered ? '0' : ''
  }
}
