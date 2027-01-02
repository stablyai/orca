import { useCallback, useRef, useSyncExternalStore } from 'react'
import { useFocusEffect } from 'expo-router'
import { useOptionalHostProtocolGates } from '../../../components/host-connection/host-protocol-gates-context'
import { hostOs } from '../../../platform/host-os'
import type { MobileTextInputHandle } from '../../../platform/text-input/text-input-handle'
import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { resolveMobileTerminalInputGate } from '../../input-delivery/terminal-input-connection-gate'
import { encodeTerminalKeyForModes } from '../../key-input/terminal-key-mode-encoding'
import { reopensFocusedInputWhenKeyboardHidden } from '../../keyboard/terminal-live-input-keyboard-reopen'
import type { TerminalLiveInputSender } from '../../live-input/terminal-live-input-sender'
import type { TerminalLiveInputFailure } from '../../live-input/terminal-live-pending-flush-state'
import { useTerminalLiveInputCommit } from '../../live-input/use-terminal-live-input-commit'
import { useTerminalLiveInputFocus } from '../../live-input/use-terminal-live-input-focus'

/** Typing straight into the terminal in front: the field, when it may be used, and its way to the computer. */
export function useSessionLiveInput(
  scope: Pick<
    MobileSessionGroups,
    'route' | 'connection' | 'tabState' | 'liveInputDraft' | 'streams' | 'selection'
  >
) {
  const { hostId, worktreeId } = scope.route
  const { connState, presentedConnState, client, clientId } = scope.connection
  const { activeHandle } = scope.tabState
  const { setLiveInputCapture } = scope.liveInputDraft
  const { ptyModesRef, terminalResume } = scope.streams
  const { activeHandleRef, activeSessionTabTypeRef, activeSessionTab } = scope.selection
  const liveInputRef = useRef<MobileTextInputHandle>(null)
  const liveInputHiddenRef = useRef(false)
  const liveInputFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sendLiveTerminalInputRef = useRef<TerminalLiveInputSender>(async () => false)
  const onLiveInputSendFailureRef = useRef<(failure: TerminalLiveInputFailure) => void>(() => {})
  const handleLiveInputSendFailure = useCallback((failure: TerminalLiveInputFailure) => {
    onLiveInputSendFailureRef.current(failure)
  }, [])
  // The terminal a dictation started in, so its words land there after a switch.
  const dictationRouteContextRef = useRef<{ readonly handle: string } | null>(null)
  const framesLivePaste = useCallback(
    (handle: string): boolean => ptyModesRef.current.get(handle)?.bracketedPasteMode === true,
    []
  )
  const hostPlatform = useOptionalHostProtocolGates()?.hostPlatform
  // Android and desktop browsers keep caret keys in a visible field.
  const appOwnsCaretKeys = useCallback(
    (handle: string): boolean =>
      hostOs() === 'ios' && ptyModesRef.current.get(handle)?.altScreen === true,
    []
  )
  const encodeSpecialKey = useCallback(
    (handle: string, bytes: string): string =>
      encodeTerminalKeyForModes(bytes, ptyModesRef.current.get(handle), hostPlatform),
    [hostPlatform]
  )
  const {
    clearPendingLiveInputCommit,
    flushPendingLiveInputBeforeExternalSend,
    getLiveInputInteractionGeneration,
    handleLiveInputAccessoryBytes,
    handleLiveInputChange,
    handleLiveInputCompositionEnd,
    handleLiveInputKeyPress,
    handleLiveInputSubmit,
    sendLiveInputClick
  } = useTerminalLiveInputCommit({
    activeHandle,
    activeHandleRef,
    activeSessionTabType: activeSessionTab?.type,
    activeSessionTabTypeRef,
    framesLivePaste,
    appOwnsCaretKeys,
    encodeSpecialKey,
    onSendFailure: handleLiveInputSendFailure,
    connected: connState === 'connected',
    fieldHiddenRef: liveInputHiddenRef,
    liveInputRef,
    sendLiveTerminalInputRef,
    setLiveInputCapture
  })
  const inputGate = resolveMobileTerminalInputGate({
    connState: presentedConnState,
    activeHandle,
    activeSessionTabType: activeSessionTab?.type
  })
  const canCompose = inputGate.canCompose
  const showsLastRows = useSyncExternalStore(
    terminalResume.subscribe,
    useCallback(() => terminalResume.showsLastRows(activeHandle), [terminalResume, activeHandle])
  )
  const canSend = inputGate.canSend && clientId !== null && !showsLastRows
  const {
    focusLiveInput,
    handleTerminalTap: focusTerminalTap,
    resetLiveInputFocus
  } = useTerminalLiveInputFocus({
    activeHandleRef,
    canSend,
    inputRef: liveInputRef,
    lifecycleIdentity: client,
    lifecycleKey: JSON.stringify([hostId, worktreeId, presentedConnState]),
    reopenFocusedInputWhenKeyboardHidden: reopensFocusedInputWhenKeyboardHidden(),
    timerRef: liveInputFocusTimerRef
  })
  useFocusEffect(
    useCallback(() => {
      // Expo retains this route while pushed screens are visible.
      return resetLiveInputFocus
    }, [resetLiveInputFocus])
  )
  return {
    liveInputRef,
    liveInputHiddenRef,
    liveInputFocusTimerRef,
    sendLiveTerminalInputRef,
    onLiveInputSendFailureRef,
    dictationRouteContextRef,
    clearPendingLiveInputCommit,
    flushPendingLiveInputBeforeExternalSend,
    handleLiveInputAccessoryBytes,
    handleLiveInputChange,
    handleLiveInputCompositionEnd,
    handleLiveInputKeyPress,
    handleLiveInputSubmit,
    sendLiveInputClick,
    canCompose,
    canSend,
    showsLastRows,
    focusLiveInput,
    focusTerminalTap,
    resetLiveInputFocus,
    getLiveInteractionGeneration: getLiveInputInteractionGeneration
  }
}
