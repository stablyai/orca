import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { SPECIAL_KEY_LABELS } from '../../key-input/terminal-key-definitions'
import { TERMINAL_RAIL_KEY_IDS } from '../../key-input/terminal-accessory-layout'
import {
  createTerminalLiveAccessoryInput,
  createTerminalLiveCustomKeyInput
} from '../../live-input/terminal-live-accessory-input'
import { isTerminalPhoneDisplayMode } from '../pane-layout/terminal-phone-display-mode'
import { isMobileTerminalTabRunningAgent } from '../../../session/tabs/mobile-terminal-tab-agent'
import { TerminalMoreKeysSheet } from './TerminalMoreKeysSheet'
import {
  MobileSessionAccessoryKeys,
  type MobileSessionAccessoryKeysController
} from './MobileSessionAccessoryKeys'
import { PHONE_DOCK_SHORTCUTS, sendPhoneDockShortcut } from './phone-dock-shortcuts'

const ARROW_IDS = ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight']
// Built-in keys the Duo's side rail already shows; the ⋯ sheet offers the rest.
const SHELL_ROW_KEY_IDS: ReadonlySet<string> = new Set(['escape', 'tab', ...ARROW_IDS])
const AGENT_ROW_KEY_IDS: ReadonlySet<string> = new Set([
  'escape',
  'shiftTab',
  'enter',
  'ctrlC',
  ...ARROW_IDS
])
// With the phone's fixed bar, the sheet's own key row carries these and the bar carries Enter.
const PHONE_SHEET_ROW_KEY_IDS: ReadonlySet<string> = new Set([...TERMINAL_RAIL_KEY_IDS, 'enter'])

export type MobileTerminalMoreKeysSheetController = Pick<
  MobileSessionGroups,
  | 'tabState'
  | 'terminalState'
  | 'keyPreferences'
  | 'selection'
  | 'liveInput'
  | 'streamDisplay'
  | 'terminalSend'
  | 'accessorySelection'
  | 'attachments'
  | 'dockKeys'
> &
  MobileSessionAccessoryKeysController

// The ⋯ sheet of the terminal's key row, opened from the row or from the Duo's side rail.
export function MobileTerminalMoreKeysSheet({
  controller,
  visible,
  besideRail,
  phoneBar,
  onClose
}: {
  controller: MobileTerminalMoreKeysSheetController
  visible: boolean
  /** Opened from the Duo's side rail, which shows its own set of keys. */
  besideRail: boolean
  /** Opened from the phone's fixed bar: the sheet holds the rest of the key row and a ✕. */
  phoneBar: boolean
  onClose: () => void
}) {
  const { activeHandle } = controller.tabState
  const { activeSessionTab } = controller.selection
  const { customKeys, setShowCustomKeyModal, setDeleteKeyTarget, visibleBuiltInAccessoryKeys } =
    controller.keyPreferences
  const { terminalModes, canPaste } = controller.terminalState
  const { canSend } = controller.liveInput
  const { isAttaching, isAttachmentBusy, attachImage, handlePaste } = controller.attachments
  const { toggleDisplayMode } = controller.streamDisplay
  const { handleAccessoryKey } = controller.terminalSend
  const { dockKeys } = controller
  const runsAgent =
    activeSessionTab?.type === 'terminal' && isMobileTerminalTabRunningAgent(activeSessionTab)
  const fromPhoneBar = phoneBar && !besideRail
  return (
    <TerminalMoreKeysSheet
      visible={visible}
      onClose={onClose}
      showClose={fromPhoneBar}
      keyRow={
        fromPhoneBar ? <MobileSessionAccessoryKeys controller={controller} variant="sheet" /> : null
      }
      canSend={canSend}
      canPaste={canPaste}
      isAttaching={isAttaching}
      isAttachmentBusy={isAttachmentBusy}
      phoneDisplay={isTerminalPhoneDisplayMode(activeHandle, terminalModes)}
      rowKeyIds={
        besideRail
          ? runsAgent
            ? AGENT_ROW_KEY_IDS
            : SHELL_ROW_KEY_IDS
          : phoneBar
            ? PHONE_SHEET_ROW_KEY_IDS
            : TERMINAL_RAIL_KEY_IDS
      }
      builtInKeys={visibleBuiltInAccessoryKeys}
      customKeys={customKeys}
      onPaste={() => void handlePaste()}
      onAttachImage={() => void attachImage('library')}
      onAttachFile={() => void attachImage('files')}
      onToggleDisplay={() => {
        if (activeHandle) {
          void toggleDisplayMode(activeHandle)
        }
      }}
      onBuiltInKey={(key) => {
        if (fromPhoneBar && PHONE_DOCK_SHORTCUTS.includes(key)) {
          if (activeHandle && activeHandle === controller.selection.activeHandleRef.current) {
            sendPhoneDockShortcut(key, controller)
          }
        } else if (SPECIAL_KEY_LABELS[key.id]) {
          dockKeys.sendKey(key.id)
        } else {
          void handleAccessoryKey(createTerminalLiveAccessoryInput(key))
        }
      }}
      onSpecialKey={dockKeys.sendKey}
      onCustomKey={(key) => void handleAccessoryKey(createTerminalLiveCustomKeyInput(key))}
      onDeleteCustomKey={setDeleteKeyTarget}
      onAddCustomKey={() => setShowCustomKeyModal(true)}
    />
  )
}
