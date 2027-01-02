import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import {
  isAndroidUserAgent,
  reportedLiveInputComposing
} from '../../platform/text-input/live-input-composing-range'
import { getTerminalLiveSpecialKeyDecision } from './terminal-live-text-commit'
import {
  applyHiddenLiveInputOrder,
  createHiddenFieldOrderState,
  EMPTY_HIDDEN_FIELD_ORDER_STATE,
  type HiddenFieldOrderState
} from './terminal-live-hidden-field-order'
import {
  consumeTerminalLiveEndedSessionEcho,
  type TerminalLiveEndedSessionEcho,
  type TerminalLiveInputChangeEvent,
  type TerminalLiveInputKeyPressEvent
} from './terminal-live-input'
import type { TerminalLiveAccessoryInput } from './terminal-live-accessory-input'
import type { TerminalLiveInputSender } from './terminal-live-input-sender'
import { writeTerminalLiveInputText } from './terminal-live-input-text-write'
import { normalizeTerminalTextInput } from './terminal-text-input-normalization'
import { useTerminalLivePendingInputFlush } from './use-terminal-live-pending-input-flush'
import type { TerminalLiveInputFailure } from './terminal-live-pending-flush-state'
import {
  isLiveInputCaretAtFieldEnd,
  useTerminalLiveAccessoryInputCommit,
  type TerminalLiveAccessoryInputCommitResult
} from './use-terminal-live-accessory-input-commit'

type TerminalLiveInputCommitOptions<TTabType extends string> = {
  readonly activeHandle: string | null
  readonly activeHandleRef: RefObject<string | null>
  readonly activeSessionTabType: TTabType | null | undefined
  readonly activeSessionTabTypeRef: RefObject<TTabType | null>
  readonly framesLivePaste?: (handle: string) => boolean
  readonly appOwnsCaretKeys?: (handle: string) => boolean
  readonly encodeSpecialKey: (handle: string, bytes: string) => string
  readonly onSendFailure?: (failure: TerminalLiveInputFailure) => void
  readonly connected: boolean
  readonly fieldHiddenRef?: RefObject<boolean>
  readonly liveInputRef: RefObject<TextInputInstance | null>
  readonly sendLiveTerminalInputRef: RefObject<TerminalLiveInputSender>
  readonly setLiveInputCapture: (text: string) => void
}

type TerminalLiveInputCommitHandlers = {
  readonly clearPendingLiveInputCommit: () => void
  readonly flushPendingLiveInputBeforeExternalSend: (handle: string) => Promise<boolean>
  readonly getLiveInputInteractionGeneration: () => number
  readonly handleLiveInputAccessoryBytes: (
    input: TerminalLiveAccessoryInput
  ) => Promise<TerminalLiveAccessoryInputCommitResult>
  readonly handleLiveInputChange: (event: TerminalLiveInputChangeEvent) => void
  readonly handleLiveInputCompositionEnd: (text: string) => void
  readonly handleLiveInputKeyPress: (event: TerminalLiveInputKeyPressEvent) => void
  readonly handleLiveInputSubmit: () => Promise<boolean>
  readonly sendLiveInputClick: (handle: string, bytes: string) => Promise<boolean>
}

export function useTerminalLiveInputCommit<TTabType extends string>({
  activeHandle,
  activeHandleRef,
  activeSessionTabType,
  activeSessionTabTypeRef,
  framesLivePaste,
  appOwnsCaretKeys,
  encodeSpecialKey,
  onSendFailure,
  connected,
  fieldHiddenRef,
  liveInputRef,
  sendLiveTerminalInputRef,
  setLiveInputCapture
}: TerminalLiveInputCommitOptions<TTabType>): TerminalLiveInputCommitHandlers {
  const liveInputInteractionGenerationRef = useRef(0)
  // Click guards compare against the field text cleared before the cursor moved.
  const liveInputTextRef = useRef('')
  const hiddenFieldOrderRef = useRef<HiddenFieldOrderState>(EMPTY_HIDDEN_FIELD_ORDER_STATE)
  const endedSessionTextRef = useRef<TerminalLiveEndedSessionEcho | null>(null)
  const updateLiveInputCapture = useCallback(
    (text: string) => {
      liveInputTextRef.current = text
      hiddenFieldOrderRef.current = createHiddenFieldOrderState(text)
      setLiveInputCapture(text)
    },
    [setLiveInputCapture]
  )
  const advanceLiveInputInteractionGeneration = useCallback(() => {
    liveInputInteractionGenerationRef.current += 1
  }, [])
  // Drop the cleared field's late native echo of whatever session just ended.
  const recordEndedSession = useCallback((handle: string) => {
    const fieldText = liveInputTextRef.current
    if (fieldText.length > 0) {
      endedSessionTextRef.current = { handle, text: fieldText, at: Date.now() }
    }
  }, [])
  const {
    applyLiveInputMirror,
    clearPendingLiveInputCommit,
    endLiveInputSessionThenSend,
    flushPendingLiveInputText,
    heldLiveInputTextRef,
    liveInputComposingRef,
    pendingLiveInputHandleRef,
    queueLiveInputControl,
    sentLiveInputTextRef,
    waitForPendingLiveInputFlush
  } = useTerminalLivePendingInputFlush({
    activeHandleRef,
    activeSessionTabTypeRef,
    framesLivePaste,
    liveInputRef,
    onFieldSessionEnded: recordEndedSession,
    onSendFailure,
    sendLiveTerminalInputRef,
    setLiveInputCapture: updateLiveInputCapture
  })

  useEffect(() => {
    // Outages make delivered echo unknown; reset mirror state or the next send may corrupt PTY text.
    if (!connected) {
      clearPendingLiveInputCommit()
    }
  }, [connected, clearPendingLiveInputCommit])

  // Refused before the mirror can hold it, or a composition's timer would send it after the reconnect.
  const refusesInput = useCallback((): boolean => {
    if (!connected) {
      clearPendingLiveInputCommit()
      onSendFailure?.('not-connected')
    }
    return !connected
  }, [clearPendingLiveInputCommit, connected, onSendFailure])

  useEffect(() => {
    const pendingHandle = pendingLiveInputHandleRef.current
    if (!pendingHandle) {
      return
    }
    // Null tab type during list lag is unknown; only a known switch retires input, while flush guards still reject stale targets.
    if (
      !activeHandle ||
      pendingHandle !== activeHandle ||
      (activeSessionTabType != null && activeSessionTabType !== 'terminal')
    ) {
      clearPendingLiveInputCommit()
    }
  }, [activeHandle, activeSessionTabType, clearPendingLiveInputCommit])

  const flushPendingLiveInputBeforeExternalSend = useCallback(
    async (handle: string): Promise<boolean> => {
      advanceLiveInputInteractionGeneration()
      const pendingHandle = pendingLiveInputHandleRef.current
      if (pendingHandle && pendingHandle !== handle) {
        clearPendingLiveInputCommit()
        return waitForPendingLiveInputFlush()
      }
      // External bytes follow field echo; end the field session so later diffs cannot erase dictation/paste.
      if (pendingHandle === handle) {
        return flushPendingLiveInputText(handle)
      }
      return waitForPendingLiveInputFlush()
    },
    [
      advanceLiveInputInteractionGeneration,
      clearPendingLiveInputCommit,
      flushPendingLiveInputText,
      waitForPendingLiveInputFlush
    ]
  )

  // Clicks, Return and held-text controls leave the mirror’s assumed field; start a new editing session.
  const endFieldSessionThenSend = useCallback<TerminalLiveInputSender>(
    (handle, bytes, origin, enqueue) => {
      if (refusesInput()) {
        return Promise.resolve(false)
      }
      advanceLiveInputInteractionGeneration()
      recordEndedSession(handle)
      return endLiveInputSessionThenSend(handle, bytes, origin, enqueue)
    },
    [
      advanceLiveInputInteractionGeneration,
      endLiveInputSessionThenSend,
      recordEndedSession,
      refusesInput
    ]
  )

  const sendLiveInputClick = useCallback(
    (handle: string, bytes: string) => endFieldSessionThenSend(handle, bytes, 'pointer'),
    [endFieldSessionThenSend]
  )

  const handleLiveInputChange = useCallback(
    ({ nativeEvent }: TerminalLiveInputChangeEvent) => {
      if (!activeHandle) {
        clearPendingLiveInputCommit()
        return
      }
      if (refusesInput()) {
        return
      }
      // Echo native field text verbatim so iOS keeps dictation/IME alive; normalize only the PTY mirror.
      advanceLiveInputInteractionGeneration()
      // DOM input signals fresh edits even when mobile keyboards omit key events.
      if (nativeEvent.inputType) {
        endedSessionTextRef.current = null
      } else if (
        consumeTerminalLiveEndedSessionEcho(
          endedSessionTextRef,
          activeHandleRef.current,
          nativeEvent.text,
          () => writeTerminalLiveInputText(liveInputRef, '')
        )
      ) {
        return
      }
      const mirrorText = applyHiddenLiveInputOrder({
        fieldHidden: fieldHiddenRef?.current === true,
        orderRef: hiddenFieldOrderRef,
        liveInputRef,
        nativeEvent,
        updateLiveInputCapture
      })
      void applyLiveInputMirror(
        activeHandle,
        normalizeTerminalTextInput(mirrorText),
        reportedLiveInputComposing(nativeEvent.isComposing)
      )
    },
    [
      activeHandle,
      activeHandleRef,
      advanceLiveInputInteractionGeneration,
      applyLiveInputMirror,
      clearPendingLiveInputCommit,
      fieldHiddenRef,
      liveInputRef,
      refusesInput,
      updateLiveInputCapture
    ]
  )

  // A commit with no trailing input event would otherwise stay held until the next key.
  const handleLiveInputCompositionEnd = useCallback(
    (text: string) => handleLiveInputChange({ nativeEvent: { text, isComposing: false } }),
    [handleLiveInputChange]
  )

  const getLiveInputInteractionGeneration = useCallback(
    () => liveInputInteractionGenerationRef.current,
    []
  )

  const handleLiveInputKeyPress = useCallback(
    (event: TerminalLiveInputKeyPressEvent) => {
      if (!activeHandle) {
        return
      }
      advanceLiveInputInteractionGeneration()
      endedSessionTextRef.current = null
      const ownsPendingState = pendingLiveInputHandleRef.current === activeHandle
      if (pendingLiveInputHandleRef.current && !ownsPendingState) {
        clearPendingLiveInputCommit()
      }
      // Key events precede the caret move, so this is where the key starts from.
      const caretAtFieldEnd = isLiveInputCaretAtFieldEnd(liveInputRef, liveInputTextRef)
      const decision = getTerminalLiveSpecialKeyDecision({
        key: event.nativeEvent.key,
        heldText: ownsPendingState ? heldLiveInputTextRef.current : '',
        sentText: ownsPendingState ? sentLiveInputTextRef.current : '',
        caretAtFieldEnd,
        // A caret placed inside the field stays local: the terminal cursor is at the end of the text.
        forwardCaretKeys:
          !event.nativeEvent.isComposing &&
          liveInputComposingRef.current !== true &&
          ((fieldHiddenRef?.current === true && isAndroidUserAgent()) ||
            (caretAtFieldEnd &&
              !event.nativeEvent.metaKey &&
              appOwnsCaretKeys?.(activeHandle) === true))
      })
      switch (decision.kind) {
        case 'ignore':
        case 'local-edit':
          return
        case 'send-now':
          if (!refusesInput()) {
            void queueLiveInputControl(activeHandle, encodeSpecialKey(activeHandle, decision.bytes))
          }
          return
        case 'commit-held-then-send':
          void endFieldSessionThenSend(activeHandle, encodeSpecialKey(activeHandle, decision.bytes))
          return
        default:
          decision satisfies never
      }
    },
    [
      activeHandle,
      advanceLiveInputInteractionGeneration,
      clearPendingLiveInputCommit,
      encodeSpecialKey,
      endFieldSessionThenSend,
      fieldHiddenRef,
      appOwnsCaretKeys,
      liveInputComposingRef,
      liveInputRef,
      queueLiveInputControl,
      refusesInput
    ]
  )

  const handleLiveInputAccessoryBytes = useTerminalLiveAccessoryInputCommit({
    activeHandle,
    appOwnsCaretKeys,
    applyLiveInputMirror,
    clearPendingLiveInputCommit,
    endLiveInputSessionThenSend: endFieldSessionThenSend,
    heldLiveInputTextRef,
    hiddenFieldOrderRef,
    liveInputComposingRef,
    liveInputRef,
    liveInputTextRef,
    onInteraction: advanceLiveInputInteractionGeneration,
    pendingLiveInputHandleRef,
    queueLiveInputControl,
    sentLiveInputTextRef,
    setLiveInputCapture: updateLiveInputCapture
  })

  const handleLiveInputSubmit = useCallback((): Promise<boolean> => {
    if (!activeHandle) {
      return Promise.resolve(false)
    }
    return endFieldSessionThenSend(activeHandle, '\r')
  }, [activeHandle, endFieldSessionThenSend])

  return {
    clearPendingLiveInputCommit,
    flushPendingLiveInputBeforeExternalSend,
    getLiveInputInteractionGeneration,
    handleLiveInputAccessoryBytes,
    handleLiveInputChange,
    handleLiveInputCompositionEnd,
    handleLiveInputKeyPress,
    handleLiveInputSubmit,
    sendLiveInputClick
  }
}
