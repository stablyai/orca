import { useCallback, useRef } from 'react'
import { triggerError } from '../../../platform/haptics/haptics'
import { currentSoftKeyboardHeight } from '../../../platform/keyboard/keyboard-occlusion'
import { terminalInputSend } from '../../host-operations/mobile-terminal-operations'
import {
  buildTerminalSendParams,
  TERMINAL_INPUT_SEND_OPTIONS
} from '../../input-delivery/terminal-send-request'
import { clearTerminalLiveInputFocusTimer } from '../../live-input/terminal-live-input'
import { normalizeTerminalTextInput } from '../../live-input/terminal-text-input-normalization'
import type { MobileSessionTerminalWebviewModel } from '../use-mobile-session-terminal-webview'
import type { useAgentSendKeyboardDismissal } from './use-agent-send-keyboard-dismissal'

export function useTerminalMessageSendAction(
  scope: MobileSessionTerminalWebviewModel,
  dismissKeyboardAfterAgentSend: ReturnType<typeof useAgentSendKeyboardDismissal>
) {
  const {
    client,
    sendTerminalOrderedInput,
    terminalRefs,
    activeHandle,
    activeSessionTab,
    deviceTokenRef,
    liveInputRef,
    liveInputFocusTimerRef,
    blockLiveInputForMessageSend,
    flushPendingLiveInputBeforeExternalSend,
    getSendCompletionGeneration,
    canSend,
    messageInputRef,
    terminalDraft,
    setTerminalDraft,
    toggleTerminalMessageMode
  } = scope
  const sendingMessageRef = useRef(false)
  const latestDraftRef = useRef(terminalDraft)
  latestDraftRef.current = terminalDraft

  // Message mode: the composed line plus Enter; a refused send keeps the text to retry.
  async function handleSendTerminalMessage() {
    const draft = terminalDraft ?? ''
    if (!client || !activeHandle || !canSend || sendingMessageRef.current || !draft.trim()) {
      return
    }
    sendingMessageRef.current = true
    const unblockLiveInput = blockLiveInputForMessageSend(activeHandle)
    const sendOrigin = { tab: activeSessionTab, generation: getSendCompletionGeneration() }
    try {
      const flushed = await flushPendingLiveInputBeforeExternalSend(activeHandle)
      if (!flushed) {
        triggerError()
        return
      }
      const response = await sendTerminalOrderedInput(
        client,
        buildTerminalSendParams({
          terminal: activeHandle,
          text: normalizeTerminalTextInput(draft),
          enter: true,
          deviceToken: deviceTokenRef.current
        }),
        TERMINAL_INPUT_SEND_OPTIONS
      )
      const accepted = terminalInputSend.interpret(response) === true
      let draftUnchanged = latestDraftRef.current === draft
      if (accepted) {
        terminalRefs.current.get(activeHandle)?.scrollToBottom()
        setTerminalDraft(activeHandle, (current) => {
          draftUnchanged = current === draft
          return draftUnchanged ? '' : current
        })
      } else {
        triggerError()
      }
      if (draftUnchanged) {
        dismissKeyboardAfterAgentSend(sendOrigin, accepted)
      }
    } catch {
      triggerError()
    } finally {
      unblockLiveInput()
      sendingMessageRef.current = false
    }
  }

  const toggleInputMode = useCallback(() => {
    if (!activeHandle || sendingMessageRef.current) {
      return
    }
    const keepKeyboard =
      currentSoftKeyboardHeight() > 0 ||
      liveInputRef.current?.isFocused() === true ||
      messageInputRef.current?.isFocused() === true
    clearTerminalLiveInputFocusTimer(liveInputFocusTimerRef)
    const message = toggleTerminalMessageMode(activeHandle)
    if (keepKeyboard) {
      return (message ? messageInputRef : liveInputRef).current?.focus()
    }
  }, [
    activeHandle,
    liveInputFocusTimerRef,
    liveInputRef,
    messageInputRef,
    toggleTerminalMessageMode
  ])

  return { handleSendTerminalMessage, toggleInputMode }
}
