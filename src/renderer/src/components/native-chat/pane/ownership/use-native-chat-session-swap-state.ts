import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import type { NativeChatOptionPickerRequest } from '@/components/native-chat/session/options/controls/native-chat-option-picker-request'

/**
 * Per-session UI state that resets on chat swaps without remounting the shared chat surface,
 * and tracks same-session conversation replacements (rewind / `/clear`) that do need a fresh transcript list.
 */
export function useNativeChatSessionSwapState(
  sessionId: string,
  epoch: string | null,
  clears: number
): {
  optionPickerRequest: NativeChatOptionPickerRequest | null
  setOptionPickerRequest: Dispatch<SetStateAction<NativeChatOptionPickerRequest | null>>
  /** Opens the picker on one option, as a slash command does (a paused send's button). */
  openOptionPicker: (id: string) => void
  transcriptResetCount: number
} {
  const [optionPickerState, setOptionPickerState] = useState<{
    sessionId: string
    request: NativeChatOptionPickerRequest | null
  }>({ sessionId, request: null })
  const optionPickerRequest =
    optionPickerState.sessionId === sessionId ? optionPickerState.request : null
  const setOptionPickerRequest = useCallback<
    Dispatch<SetStateAction<NativeChatOptionPickerRequest | null>>
  >(
    (action) =>
      setOptionPickerState((previous) => {
        const current = previous.sessionId === sessionId ? previous.request : null
        return {
          sessionId,
          request: typeof action === 'function' ? action(current) : action
        }
      }),
    [sessionId]
  )
  const openOptionPicker = useCallback(
    (id: string) => setOptionPickerRequest({ id, consume: () => setOptionPickerRequest(null) }),
    [setOptionPickerRequest]
  )

  const [transcriptReset, setTranscriptReset] = useState(() => ({
    sessionId,
    epoch,
    clears,
    resets: 0
  }))
  let transcriptResetCount = transcriptReset.resets
  if (
    transcriptReset.sessionId !== sessionId ||
    transcriptReset.epoch !== epoch ||
    transcriptReset.clears !== clears
  ) {
    const sameSession = transcriptReset.sessionId === sessionId
    const conversationReplaced =
      sameSession &&
      ((transcriptReset.epoch !== null && epoch !== null && transcriptReset.epoch !== epoch) ||
        transcriptReset.clears !== clears)
    transcriptResetCount = conversationReplaced
      ? transcriptReset.resets + 1
      : transcriptReset.resets
    setTranscriptReset({ sessionId, epoch, clears, resets: transcriptResetCount })
  }

  return { optionPickerRequest, setOptionPickerRequest, openOptionPicker, transcriptResetCount }
}
