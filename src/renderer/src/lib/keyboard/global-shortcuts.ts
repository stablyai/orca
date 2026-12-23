import { useEffect, useState } from 'react'
import type { GlobalShortcutStatus } from '../../../../shared/global-shortcuts/global-shortcut-status'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'

/** Where a shortcut handed to the desktop stands; null until main answers or while inactive. */
export function useGlobalShortcutStatus(
  actionId: KeybindingActionId,
  active: boolean
): GlobalShortcutStatus | null {
  const [status, setStatus] = useState<GlobalShortcutStatus | null>(null)
  useEffect(() => {
    if (!active) {
      setStatus(null)
      return
    }
    let pushed = false
    let mounted = true
    const unsubscribe = window.api.ui.onGlobalShortcutStatus((data) => {
      if (data.actionId === actionId) {
        pushed = true
        setStatus(data.status)
      }
    })
    window.api.ui
      .getGlobalShortcutStatus(actionId)
      .then((initial) => {
        if (mounted && !pushed) {
          setStatus(initial)
        }
      })
      .catch((error: unknown) => console.warn('[global-shortcuts] Status unavailable:', error))
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [actionId, active])
  return status
}
