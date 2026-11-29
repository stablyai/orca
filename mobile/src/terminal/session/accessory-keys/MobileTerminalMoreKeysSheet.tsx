import { SPECIAL_KEY_LABELS } from '../../key-input/terminal-key-definitions'
import {
  getVisibleTerminalAccessoryKeys,
  TERMINAL_RAIL_KEY_IDS
} from '../../key-input/terminal-accessory-layout'
import { createTerminalLiveAccessoryInput } from '../../live-input/terminal-live-accessory-input'
import { isTerminalPhoneDisplayMode } from '../pane-layout/terminal-phone-display-mode'
import { isMobileTerminalTabRunningAgent } from '../../../session/tabs/mobile-terminal-tab-agent'
import { TerminalMoreKeysSheet } from './TerminalMoreKeysSheet'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { phoneTerminalRowKeyIds, type PhoneTerminalKeyRowsPlan } from './phone-terminal-key-rows'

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
  phoneRows,
  onClose
}: {
  controller: MobileSessionController
  visible: boolean
  /** Opened from the Duo's side rail, which shows its own set of keys. */
  besideRail: boolean
  /** The native phone's rows, whose keys the sheet leaves out and whose overflow it lists first. */
  phoneRows: PhoneTerminalKeyRowsPlan | null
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
  const runsAgent =
    activeSessionTab?.type === 'terminal' && isMobileTerminalTabRunningAgent(activeSessionTab)
  const rows = besideRail ? null : phoneRows
  // Keys the phone's rows had no room for come first, whether or not Settings lists them.
  const overflowIds = new Set<string>(rows?.overflow)
  const builtInKeys =
    overflowIds.size > 0
      ? [
          ...getVisibleTerminalAccessoryKeys([...overflowIds]),
          ...visibleBuiltInAccessoryKeys.filter((key) => !overflowIds.has(key.id))
        ]
      : visibleBuiltInAccessoryKeys
  return (
    <TerminalMoreKeysSheet
      visible={visible}
      onClose={onClose}
      canSend={canSend}
      canPaste={canPaste}
      isAttaching={isAttaching}
      phoneDisplay={isTerminalPhoneDisplayMode(activeHandle, terminalModes)}
      rowKeyIds={
        besideRail
          ? runsAgent
            ? AGENT_ROW_KEY_IDS
            : SHELL_ROW_KEY_IDS
          : rows
            ? phoneTerminalRowKeyIds(rows)
            : TERMINAL_RAIL_KEY_IDS
      }
      showClose={rows !== null}
      builtInKeys={builtInKeys}
      customKeys={customKeys}
      onPaste={() => void handlePaste()}
      onAttachImage={() => void attachImage('library')}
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
