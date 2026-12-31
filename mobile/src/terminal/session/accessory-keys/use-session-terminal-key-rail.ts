import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useMemo, useState } from 'react'
import type {
  BridgeTerminalKeyId,
  BridgeTerminalToolbar
} from '../../../mobile-web-shell/bridge/native-capabilities/bridge-terminal-key'
import {
  sessionCommandDockShown,
  type SessionCommandDockVisibilityState
} from '../../../session/mobile-session-command-dock-shown'
import { isTerminalPhoneDisplayMode } from '../pane-layout/terminal-phone-display-mode'
import { isMobileTerminalTabRunningAgent } from '../../../session/tabs/mobile-terminal-tab-agent'
import { useShellTerminalKeyRail } from './shell-terminal-key-rail'
import { useKeyboardOcclusion } from '../../../platform/keyboard/keyboard-occlusion'

const ESC = '\x1b'
const CTRL_C = '\x03'

export type SessionTerminalKeyRailController = Pick<
  MobileSessionGroups,
  | 'tabState'
  | 'terminalState'
  | 'keyPreferences'
  | 'selection'
  | 'liveInput'
  | 'streamDisplay'
  | 'terminalSend'
  | 'dockKeys'
  | 'presentation'
> &
  SessionCommandDockVisibilityState

/**
 * Hands the terminal's key row to the shell's side rail where the window has one (the iPhone Duo)
 * and sends each press as the row would. `keysInRail` drops the row while the rail shows it.
 */
export function useSessionTerminalKeyRail(controller: SessionTerminalKeyRailController): {
  keysInRail: boolean
  moreKeysVisible: boolean
  openMoreKeys: () => void
  closeMoreKeys: () => void
} {
  const { activeHandle } = controller.tabState
  const { activeSessionTab } = controller.selection
  const { terminalModes } = controller.terminalState
  // A tab on its way stands over this terminal, so its keys wait too.
  const covered = controller.presentation.pendingTabCovers
  const canSend = controller.liveInput.canSend && !covered
  const { directionPadEnabled } = controller.keyPreferences
  const { dockKeys } = controller
  const [moreKeysVisible, setMoreKeysVisible] = useState(false)
  const railShown =
    sessionCommandDockShown(controller) &&
    !controller.keyPreferences.showCustomKeyModal &&
    !controller.keyPreferences.deleteKeyTarget
  const keyboardVisible = useKeyboardOcclusion() > 0
  const runsAgent =
    activeSessionTab?.type === 'terminal' && isMobileTerminalTabRunningAgent(activeSessionTab)
  const phoneDisplayMode = isTerminalPhoneDisplayMode(activeHandle, terminalModes)
  const { modifiers } = dockKeys
  const toolbar = useMemo<BridgeTerminalToolbar>(
    () => ({
      canSend,
      // There is no composer to switch to: shipped shells grey their input-mode key, newer ones hide it.
      canCompose: false,
      keyboardVisible,
      liveInputEnabled: true,
      phoneDisplayMode,
      runsAgent,
      modifiers,
      directionPadEnabled
    }),
    [canSend, keyboardVisible, phoneDisplayMode, runsAgent, modifiers, directionPadEnabled]
  )
  const railKeys = useShellTerminalKeyRail(
    railShown,
    (id: BridgeTerminalKeyId) => {
      // A press queued for a terminal that is no longer active must not land on the new one.
      if (!railShown || covered || controller.selection.activeHandleRef.current !== activeHandle) {
        return
      }
      if (id === 'toggleKeyboard') {
        if (keyboardVisible) {
          controller.terminalSend.dismissSoftwareKeyboard()
        } else if (canSend) {
          controller.liveInput.liveInputRef.current?.focus()
        }
        return
      }
      // Sent by shipped shells only; the terminal has one input now.
      if (id === 'toggleInputMode') {
        return
      }
      if (id === 'moreKeys') {
        setMoreKeysVisible(true)
        return
      }
      if (!canSend) {
        return
      }
      if (id === 'toggleDisplayMode') {
        if (activeHandle) {
          void controller.streamDisplay.toggleDisplayMode(activeHandle)
        }
      } else if (id === 'ctrl' || id === 'alt' || id === 'shift') {
        dockKeys.tapModifier(id)
      } else if (id === 'shiftTab') {
        void controller.terminalSend.handleAccessoryKey({ bytes: `${ESC}[Z` })
      } else if (id === 'ctrlC') {
        void controller.terminalSend.handleAccessoryKey({ bytes: CTRL_C })
      } else {
        dockKeys.sendKey(id.startsWith('char:') ? id.slice('char:'.length) : id)
      }
    },
    activeHandle,
    toolbar
  )
  return {
    keysInRail: railKeys.length > 0,
    moreKeysVisible,
    openMoreKeys: () => setMoreKeysVisible(true),
    closeMoreKeys: () => setMoreKeysVisible(false)
  }
}
