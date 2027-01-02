import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useCallback, useEffect, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import {
  sessionCommandDockShown,
  type SessionCommandDockVisibilityState
} from '../../../session/mobile-session-command-dock-shown'
import { PHONE_DOCK_MIN_WIDTH, phoneDockHeight } from './phone-dock-geometry'

// Let the shell report the keyboard's dismissal, then expire the tap if it never does.
const KEYBOARD_DISMISS_TIMEOUT_MS = 750
type MoreRequest = { scope: string; mode: 'inline' | 'await-keyboard' | 'sheet' }

export type PhoneDockExpansionController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'tabState'
  | 'terminalState'
  | 'keyPreferences'
  | 'selection'
  | 'terminalSend'
  | 'attachments'
> &
  SessionCommandDockVisibilityState

export function usePhoneDockExpansion({
  controller,
  enabled,
  terminalHeight,
  width,
  keyboardLift,
  fieldShown
}: {
  controller: PhoneDockExpansionController
  enabled: boolean
  terminalHeight: number
  width: number
  keyboardLift: number
  fieldShown: boolean
}) {
  const executionHost = useWorkspaceExecutionHost()
  const [routeFocused, setRouteFocused] = useState(false)
  const [request, setRequest] = useState<MoreRequest | null>(null)
  const collapse = useCallback(() => setRequest(null), [])
  const cancelAwait = useCallback(() => {
    setRequest((current) => (current?.mode === 'await-keyboard' ? null : current))
  }, [])
  useFocusEffect(
    useCallback(() => {
      setRouteFocused(true)
      return () => {
        setRouteFocused(false)
        collapse()
      }
    }, [collapse])
  )

  const { activeHandle } = controller.tabState
  const { activeSessionTab } = controller.selection
  const { hostId, worktreeId } = controller.route
  const { terminalKeyboardMetrics, selectModeActive } = controller.terminalState
  const scope = JSON.stringify([
    hostId,
    executionHost,
    worktreeId,
    activeSessionTab?.id,
    activeHandle
  ])
  const eligible =
    enabled &&
    routeFocused &&
    activeHandle !== null &&
    activeSessionTab?.type === 'terminal' &&
    sessionCommandDockShown(controller) &&
    !selectModeActive &&
    !controller.keyPreferences.showCustomKeyModal &&
    controller.keyPreferences.deleteKeyTarget === null
  const heightAbove = (lift: number) =>
    width < PHONE_DOCK_MIN_WIDTH
      ? null
      : phoneDockHeight({
          terminalHeight,
          keyboardLift: lift,
          fieldShown,
          metrics: activeHandle ? terminalKeyboardMetrics.get(activeHandle) : undefined
        })
  const fitted = heightAbove(keyboardLift)
  const current = eligible && request?.scope === scope ? request : null
  if (request && (!current || (current.mode === 'inline' && fitted === null))) {
    setRequest(null)
  } else if (current?.mode === 'await-keyboard' && keyboardLift === 0) {
    setRequest(fitted === null ? null : { scope, mode: 'inline' })
  }

  useEffect(() => {
    if (current?.mode === 'await-keyboard') {
      const timer = setTimeout(cancelAwait, KEYBOARD_DISMISS_TIMEOUT_MS)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [current, cancelAwait])

  const height = current?.mode === 'inline' ? fitted : null
  useBackClaim(
    height === null
      ? null
      : () => {
          collapse()
          return true
        }
  )

  const toggle = () => {
    if (!eligible) {
      return
    }
    if (current) {
      collapse()
      return
    }
    controller.attachments.cancelPendingInlineAttachment()
    if (fitted !== null) {
      setRequest({ scope, mode: 'inline' })
    } else if (keyboardLift > 0 && heightAbove(0) !== null) {
      setRequest({ scope, mode: 'await-keyboard' })
      controller.terminalSend.dismissSoftwareKeyboard()
    } else {
      setRequest({ scope, mode: 'sheet' })
    }
  }
  return {
    height,
    toggle,
    collapse,
    cancelAwait,
    sheetScope: eligible ? scope : null,
    sheetVisible: current?.mode === 'sheet'
  }
}
