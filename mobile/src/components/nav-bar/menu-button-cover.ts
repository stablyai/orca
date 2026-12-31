import { Platform, type HostInstance } from 'react-native'

type SetCovered = (covered: boolean) => void

/** How each button hides itself; one sharing a capsule hides the capsule, whose corner would show too. */
const coverable = new WeakMap<object, SetCovered>()

export function registerCoverable(button: HostInstance, setCovered: SetCovered): void {
  coverable.set(button, setCovered)
}

/** Hides the button a menu grows over; the returned function shows it again as the menu shrinks back into it. */
export function coverButton(button: HostInstance): () => void {
  // Through the button's own state: the app does not reliably undo a style set on the view from outside.
  const setCovered = coverable.get(button)
  if (setCovered) {
    setCovered(true)
    // The same setter: the button may join or leave a capsule while its menu is open.
    return () => setCovered(false)
  }
  const node: unknown = button
  // Platform first: the app has an HTMLElement of its own, without a style.
  if (Platform.OS === 'web' && node instanceof HTMLElement) {
    node.style.opacity = '0'
    return () => {
      node.style.opacity = ''
    }
  }
  return () => {}
}
