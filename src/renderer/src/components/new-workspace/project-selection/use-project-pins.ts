import { useCallback } from 'react'
import { keybindingMatchesInput } from '#shared/keybindings/matching-input'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import {
  moveProjectPin,
  placeProjectPin,
  toggleProjectPin
} from '@/lib/workspace/creation/pinned-projects'
import { appStoreActions } from '@/store/actions'

export const PROJECT_PIN_KEYBINDING = 'Alt+P'

/** Alt+P pins the armed project; Alt+Up and Alt+Down move its pin. */
export function useProjectPins({
  options,
  pinnedIds,
  query,
  armedKey,
  arm,
  deriveRowKeys
}: {
  options: readonly NewWorkspaceProjectOption[]
  pinnedIds: readonly string[]
  query: string
  armedKey: string | null
  arm: (key: string) => void
  deriveRowKeys: (query: string, pins?: readonly string[]) => string[]
}) {
  const isShown = useCallback(
    (id: string): boolean => options.some((option) => option.id === id),
    [options]
  )
  const movePin = (id: string, overId: string): void =>
    appStoreActions.setPinnedProjectIds(moveProjectPin(pinnedIds, isShown, id, overId))

  /** The row moves between sections; the cursor stays where the pointer is. */
  const togglePinInPlace = (id: string): void => {
    const pins = toggleProjectPin(pinnedIds, id)
    const at = deriveRowKeys(query).indexOf(id)
    appStoreActions.setPinnedProjectIds(pins)
    arm(deriveRowKeys(query, pins)[at] ?? id)
  }

  const handlePinKey = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): boolean => {
      if (!armedKey || !isShown(armedKey)) {
        return false
      }
      if (keybindingMatchesInput(PROJECT_PIN_KEYBINDING, event, getShortcutPlatform())) {
        arm(armedKey)
        appStoreActions.setPinnedProjectIds(toggleProjectPin(pinnedIds, armedKey))
        return true
      }
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      if (!step || !event.altKey || query) {
        return false
      }
      const shown = pinnedIds.filter(isShown)
      const from = shown.indexOf(armedKey)
      const over = from === -1 ? undefined : shown[from + step]
      if (over) {
        arm(armedKey)
        appStoreActions.setPinnedProjectIds(moveProjectPin(pinnedIds, isShown, armedKey, over))
      }
      return from !== -1
    },
    [arm, armedKey, isShown, pinnedIds, query]
  )

  return { togglePinInPlace, movePin, handlePinKey }
}

/** In the row, Alt+P pins the focused project; Alt+Left and Alt+Right move its pin. Null for any other key. */
export function pinsAfterRowKey(
  event: React.KeyboardEvent,
  id: string,
  pinnedIds: readonly string[],
  shownIds: readonly string[]
): readonly string[] | null {
  if (keybindingMatchesInput(PROJECT_PIN_KEYBINDING, event, getShortcutPlatform())) {
    return toggleProjectPin(pinnedIds, id)
  }
  const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
  if (!step || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null
  }
  const shownPins = shownIds.filter((shown) => pinnedIds.includes(shown))
  const to = shownPins.indexOf(id) + step
  if (!shownPins.includes(id) || to < 0 || to >= shownPins.length) {
    return null
  }
  const otherPins = shownPins.filter((shown) => shown !== id)
  return placeProjectPin(pinnedIds, otherPins, id, to)
}
