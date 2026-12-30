import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useCallback, useRef } from 'react'
import { Keyboard } from 'react-native'
import { translate } from '../../../i18n/mobile-i18n'
import { triggerError } from '../../../platform/haptics/haptics'
import { measuredSoftKeyboardHeight } from '../../../platform/keyboard/keyboard-occlusion'
import type { createTerminalLiveAccessoryInput } from '../../live-input/terminal-live-accessory-input'
import { sendTerminalLiveAccessoryRawBytes } from '../../live-input/terminal-live-accessory-raw-send'
import {
  clearTerminalLiveInputFocusTimer,
  isTerminalLiveInputWithinByteLimit
} from '../../live-input/terminal-live-input'
import { dismissTerminalKeyboard } from '../../keyboard/terminal-keyboard-dismiss'
import { terminalInputSend } from '../../host-operations/mobile-terminal-operations'
import {
  buildTerminalSendParams,
  TERMINAL_INPUT_SEND_OPTIONS
} from '../../input-delivery/terminal-send-request'
import { normalizeTerminalTextInput } from '../../live-input/terminal-text-input-normalization'
import { encodeTerminalKeyForModes } from '../../key-input/terminal-key-mode-encoding'
import { useTerminalTextFieldSubmitBinding } from '../../live-input/use-terminal-text-field-submit-binding'
import { useAgentSendKeyboardDismissal } from './use-agent-send-keyboard-dismissal'
import type { TerminalLiveInputSender } from '../../live-input/terminal-live-input-sender'
import { useOptionalHostProtocolGates } from '../../../components/host-connection/host-protocol-gates-context'
import { classifyPredictiveInput } from '../../../../../src/shared/terminal/predictive-echo/policy'

export function useMobileSessionTerminalSendActions(
  scope: Pick<
    MobileSessionGroups,
    | 'connection'
    | 'tabState'
    | 'connectionRefs'
    | 'streams'
    | 'selection'
    | 'liveInput'
    | 'deferredActions'
    | 'feedback'
    | 'nativeChat'
    | 'terminalWebview'
    | 'hostSettings'
  >
) {
  const { client } = scope.connection
  const { sendTerminalOrderedInput } = scope.terminalWebview
  const { terminalRefs, ptyModesRef } = scope.streams
  const { activeHandle } = scope.tabState
  const { activeSessionTab, activeHandleRef, activeSessionTabTypeRef } = scope.selection
  const { deviceTokenRef, clientRef, connStateRef } = scope.connectionRefs
  const {
    liveInputRef,
    liveInputHiddenRef,
    liveInputFocusTimerRef,
    sendLiveTerminalInputRef,
    getLiveInteractionGeneration,
    handleLiveInputAccessoryBytes,
    handleLiveInputCompositionEnd,
    handleLiveInputSubmit,
    canSend
  } = scope.liveInput
  const { sessionTabActionSheetKeyboardHideSubRef, sessionTabActionSheetRequestSeqRef } =
    scope.deferredActions
  const { getSendCompletionGeneration } = scope.nativeChat
  const { scheduleDelayedAction, showToast, refusesInputWhileReconnecting } = scope.feedback
  const { terminalScrollOnUserInput } = scope.hostSettings
  const hostPlatform = useOptionalHostProtocolGates()?.hostPlatform
  const predictiveSeqRef = useRef(0)
  const TERMINAL_KEYBOARD_DISMISS_ACTION_SHEET_FALLBACK_MS = 450

  const dismissSoftwareKeyboard = useCallback(() => {
    dismissTerminalKeyboard({
      clearPendingLiveInputFocus: () => clearTerminalLiveInputFocusTimer(liveInputFocusTimerRef),
      dismissKeyboard: () => Keyboard.dismiss(),
      liveInput: liveInputRef.current
    })
  }, [])
  const dismissKeyboardAfterAgentSend = useAgentSendKeyboardDismissal(
    dismissSoftwareKeyboard,
    getSendCompletionGeneration
  )

  const submitLiveInput = useCallback(() => {
    const submit = handleLiveInputSubmit()
    const sendOrigin = {
      tab: activeSessionTab,
      generation: getSendCompletionGeneration(),
      interaction: getLiveInteractionGeneration()
    }
    void submit.then((accepted) =>
      dismissKeyboardAfterAgentSend(
        sendOrigin,
        accepted && sendOrigin.interaction === getLiveInteractionGeneration()
      )
    )
  }, [activeSessionTab, dismissKeyboardAfterAgentSend, handleLiveInputSubmit])
  const bindLiveInputField = useTerminalTextFieldSubmitBinding(
    liveInputRef,
    submitLiveInput,
    (input) => {
      if (!client || !activeHandle || !canSend) {
        return false
      }
      void handleAccessoryKey(input)
      return true
    },
    handleLiveInputCompositionEnd,
    () => liveInputHiddenRef?.current === true
  )

  async function handleAccessoryKey(
    input: ReturnType<typeof createTerminalLiveAccessoryInput>,
    targetHandle = activeHandle,
    isDeliveryTargetCurrent: () => boolean = () => true
  ): Promise<boolean> {
    if (
      !client ||
      !targetHandle ||
      targetHandle !== activeHandle ||
      !canSend ||
      !isDeliveryTargetCurrent() ||
      refusesInputWhileReconnecting()
    ) {
      return false
    }
    // Encode first so the live-input commit sees the bytes the PTY will receive.
    const encoded = {
      ...input,
      bytes: encodeTerminalKeyForModes(
        input.bytes,
        ptyModesRef.current.get(targetHandle),
        hostPlatform
      )
    }
    const accessoryCommit = await handleLiveInputAccessoryBytes(encoded)
    if (!isDeliveryTargetCurrent() || clientRef.current !== client) {
      return false
    }
    if (accessoryCommit.kind !== 'allow-raw') {
      return accessoryCommit.kind === 'handled'
    }
    const canRawSend =
      targetHandle === activeHandleRef.current &&
      activeSessionTabTypeRef.current === 'terminal' &&
      connStateRef.current === 'connected'
    const terminalRef = terminalRefs.current.get(targetHandle)
    let accessorySeq: number | null = null
    if (canRawSend) {
      if (terminalScrollOnUserInput) {
        terminalRef?.scrollToBottom()
      }
      if (classifyPredictiveInput(encoded.bytes).kind !== 'boundary') {
        accessorySeq = ++predictiveSeqRef.current
        terminalRef?.notifyPredictiveInput?.(encoded.bytes, accessorySeq)
      } else {
        terminalRef?.resetPredictiveEcho?.()
      }
    }
    const accepted = await sendTerminalLiveAccessoryRawBytes({
      client,
      sendTerminalUserInput: sendTerminalOrderedInput,
      targetHandle,
      activeHandle: activeHandleRef.current,
      activeSessionTabType: activeSessionTabTypeRef.current,
      connState: connStateRef.current,
      bytes: encoded.bytes,
      deviceToken: deviceTokenRef.current
    })
    if (accessorySeq !== null) {
      if (accepted) {
        terminalRefs.current.get(targetHandle)?.notifyPredictiveAck?.(accessorySeq)
      } else {
        terminalRefs.current.get(targetHandle)?.resetPredictiveEcho?.()
      }
    }
    return accepted
  }

  const sendLiveTerminalInput = useCallback<TerminalLiveInputSender>(
    async (handle, bytes, origin, enqueue): Promise<boolean> => {
      const text = encodeTerminalKeyForModes(
        normalizeTerminalTextInput(bytes),
        ptyModesRef.current.get(handle),
        hostPlatform
      )
      if (text.length === 0) {
        return false
      }
      if (!isTerminalLiveInputWithinByteLimit(text)) {
        triggerError()
        showToast(
          translate(
            'session.useSessionTerminalSendActions.inputTooLarge',
            'Input too large (max 256 KiB)'
          ),
          1500
        )
        return false
      }
      const rpc = clientRef.current
      // Why: callers suppress follow-up controls/toasts when this live send is stale.
      if (
        !rpc ||
        connStateRef.current !== 'connected' ||
        handle !== activeHandleRef.current ||
        activeSessionTabTypeRef.current !== 'terminal'
      ) {
        return false
      }
      // Discard live-mirror deltas behind a dying send so reconnect cannot replay stale bytes.
      const terminalRef = terminalRefs.current.get(handle)
      let predictiveSeq: number | null = null
      if (origin !== 'pointer') {
        if (terminalScrollOnUserInput) {
          terminalRef?.scrollToBottom()
        }
        if (classifyPredictiveInput(text).kind !== 'boundary') {
          predictiveSeq = ++predictiveSeqRef.current
          terminalRef?.notifyPredictiveInput?.(text, predictiveSeq)
        } else {
          terminalRef?.resetPredictiveEcho?.()
        }
      } else {
        terminalRef?.resetPredictiveEcho?.()
      }
      return sendTerminalOrderedInput(
        rpc,
        buildTerminalSendParams({
          terminal: handle,
          text,
          enter: false,
          deviceToken: deviceTokenRef.current
        }),
        TERMINAL_INPUT_SEND_OPTIONS,
        enqueue
      ).then(
        (response) => {
          const accepted = terminalInputSend.interpret(response) === true
          if (predictiveSeq !== null) {
            if (accepted) {
              terminalRefs.current.get(handle)?.notifyPredictiveAck?.(predictiveSeq)
            } else {
              terminalRefs.current.get(handle)?.resetPredictiveEcho?.()
            }
          }
          return accepted
        },
        () => {
          if (predictiveSeq !== null) {
            terminalRefs.current.get(handle)?.resetPredictiveEcho?.()
          }
          return false
        }
      )
    },
    [hostPlatform, sendTerminalOrderedInput, showToast, terminalRefs, terminalScrollOnUserInput]
  )
  sendLiveTerminalInputRef.current = sendLiveTerminalInput

  const clearSessionTabActionSheetKeyboardListener = useCallback(() => {
    sessionTabActionSheetKeyboardHideSubRef.current?.remove()
    sessionTabActionSheetKeyboardHideSubRef.current = null
  }, [])

  const openAfterKeyboardDismiss = useCallback(
    (open: () => void) => {
      // Wait for keyboard dismissal before opening the sheet or queued refocus can race under it.
      sessionTabActionSheetRequestSeqRef.current += 1
      const requestSeq = sessionTabActionSheetRequestSeqRef.current
      clearSessionTabActionSheetKeyboardListener()
      let didOpen = false
      const openAfterDismiss = () => {
        if (didOpen || requestSeq !== sessionTabActionSheetRequestSeqRef.current) {
          return
        }
        didOpen = true
        clearSessionTabActionSheetKeyboardListener()
        open()
      }

      clearTerminalLiveInputFocusTimer(liveInputFocusTimerRef)

      if ((measuredSoftKeyboardHeight() ?? 0) <= 0) {
        liveInputRef.current?.blur()
        Keyboard.dismiss()
        openAfterDismiss()
        return
      }

      sessionTabActionSheetKeyboardHideSubRef.current = Keyboard.addListener(
        'keyboardDidHide',
        openAfterDismiss
      )
      liveInputRef.current?.blur()
      Keyboard.dismiss()
      scheduleDelayedAction(openAfterDismiss, TERMINAL_KEYBOARD_DISMISS_ACTION_SHEET_FALLBACK_MS)
    },
    [clearSessionTabActionSheetKeyboardListener, scheduleDelayedAction]
  )

  return {
    handleAccessoryKey,
    sendLiveTerminalInput,
    clearSessionTabActionSheetKeyboardListener,
    openAfterKeyboardDismiss,
    dismissSoftwareKeyboard,
    dismissKeyboardAfterAgentSend,
    bindLiveInputField,
    submitLiveInput
  }
}
