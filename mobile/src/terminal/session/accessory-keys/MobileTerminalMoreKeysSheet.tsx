import { SPECIAL_KEY_LABELS } from '../../key-input/terminal-key-definitions'
import { TERMINAL_RAIL_KEY_IDS } from '../../key-input/terminal-accessory-layout'
import { createTerminalLiveAccessoryInput } from '../../live-input/terminal-live-accessory-input'
import { isTerminalPhoneDisplayMode } from '../pane-layout/terminal-phone-display-mode'
import { isMobileTerminalTabRunningAgent } from '../../../session/tabs/mobile-terminal-tab-agent'
import { TerminalMoreKeysSheet } from './TerminalMoreKeysSheet'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { useMediaPicker } from '../../../platform/media-picking/media-picker'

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

// The ⋯ sheet of the terminal's key row, opened from the row or from the Duo's side rail.
export function MobileTerminalMoreKeysSheet({
  controller,
  visible,
  besideRail,
  onClose
}: {
  controller: MobileSessionController
  visible: boolean
  /** Opened from the Duo's side rail, which shows its own set of keys. */
  besideRail: boolean
  onClose: () => void
}) {
  const {
    activeHandle,
    activeSessionTab,
    customKeys,
    setShowCustomKeyModal,
    setDeleteKeyTarget,
    visibleBuiltInAccessoryKeys,
    terminalModes,
    canPaste,
    canSend,
    isAttaching,
    attachImage,
    toggleDisplayMode,
    handleAccessoryKey,
    dockKeys: keys,
    handlePaste
  } = controller
  const { canTakePhoto } = useMediaPicker()
  const runsAgent =
    activeSessionTab?.type === 'terminal' && isMobileTerminalTabRunningAgent(activeSessionTab)
  return (
    <TerminalMoreKeysSheet
      visible={visible}
      onClose={onClose}
      canSend={canSend}
      canPaste={canPaste}
      isAttaching={isAttaching}
      phoneDisplay={isTerminalPhoneDisplayMode(activeHandle, terminalModes)}
      rowKeyIds={
        besideRail ? (runsAgent ? AGENT_ROW_KEY_IDS : SHELL_ROW_KEY_IDS) : TERMINAL_RAIL_KEY_IDS
      }
      builtInKeys={visibleBuiltInAccessoryKeys}
      customKeys={customKeys}
      onPaste={() => void handlePaste()}
      onAttachImage={() => void attachImage('library')}
      onTakePhoto={canTakePhoto ? () => void attachImage('camera') : undefined}
      onAttachFile={() => void attachImage('files')}
      onToggleDisplay={() => {
        if (activeHandle) {
          void toggleDisplayMode(activeHandle)
        }
      }}
      onBuiltInKey={(key) =>
        SPECIAL_KEY_LABELS[key.id]
          ? keys.sendKey(key.id)
          : void handleAccessoryKey(createTerminalLiveAccessoryInput(key))
      }
      onSpecialKey={keys.sendKey}
      onCustomKey={(key) => void handleAccessoryKey({ bytes: key.bytes })}
      onDeleteCustomKey={setDeleteKeyTarget}
      onAddCustomKey={() => setShowCustomKeyModal(true)}
    />
  )
}
