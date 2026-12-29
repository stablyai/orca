import { useCallback, useLayoutEffect, useRef } from 'react'
import type { NativeChatSendHandle } from './native-chat-runtime-send'

export type NativeChatSendLifecycle = {
  cancelPendingSends: () => void
  trackPendingSend: (handle: NativeChatSendHandle, pendingId?: string) => void
}

export function useNativeChatSendLifecycle(
  terminalTabId: string,
  targetPtyId: string | null,
  onPendingSendCanceled?: (pendingId: string) => void,
  cardOwnership?: {
    /** A prompt card owns the agent's input while the composer stays mounted. */
    inputOwnedByCard: boolean
    /** The agent exited, so the shell would run a delayed write as a command. */
    sendBlocked?: boolean
    /** Settles the echo of a send the card retired; it keeps the user's text visible. */
    onPendingSendRetired?: (pendingId: string) => void
    /** Settles the echo of a send its composer or terminal left behind, or the user stopped before its Enter; it returns the user's text to the draft. */
    onPendingSendAbandoned?: (pendingId: string) => void
  }
): NativeChatSendLifecycle {
  const pendingSendHandlesRef = useRef(
    new Map<
      NativeChatSendHandle,
      { cleanupTimer: ReturnType<typeof setTimeout> | null; pendingId?: string }
    >()
  )
  const settlePendingSends = useCallback(
    (
      settlementFor: (handle: NativeChatSendHandle) => ((pendingId: string) => void) | undefined,
      keepInput = false
    ) => {
      for (const [handle, entry] of pendingSendHandlesRef.current) {
        const { cleanupTimer, pendingId } = entry
        if (cleanupTimer !== null) {
          clearTimeout(cleanupTimer)
        }
        handle.cancel(keepInput)
        if (pendingId) {
          settlementFor(handle)?.(pendingId)
        }
      }
      pendingSendHandlesRef.current.clear()
    },
    []
  )
  const onPendingSendAbandoned = cardOwnership?.onPendingSendAbandoned ?? onPendingSendCanceled
  // Before its Enter the agent never got the message, so it goes back to the box.
  const cancelPendingSends = useCallback(
    () =>
      settlePendingSends((handle) =>
        handle.enterSent?.() ? onPendingSendCanceled : onPendingSendAbandoned
      ),
    [settlePendingSends, onPendingSendCanceled, onPendingSendAbandoned]
  )
  const trackPendingSend = useCallback((handle: NativeChatSendHandle, pendingId?: string) => {
    const entry = {
      cleanupTimer: null as ReturnType<typeof setTimeout> | null,
      ...(pendingId ? { pendingId } : {})
    }
    pendingSendHandlesRef.current.set(handle, entry)
    if (handle.settled) {
      void handle.settled.then(() => {
        if (pendingSendHandlesRef.current.get(handle) === entry) {
          pendingSendHandlesRef.current.delete(handle)
        }
      })
      return
    }
    entry.cleanupTimer = setTimeout(() => {
      pendingSendHandlesRef.current.delete(handle)
    }, handle.settleAfterMs)
  }, [])

  // Cancel delayed Enter/image writes during commit before a swapped PTY can close or be reused.
  useLayoutEffect(
    () => () => {
      for (const handle of pendingSendHandlesRef.current.keys()) {
        // Returning a message the agent already has would invite a second send; its own acknowledgment settles it.
        if (handle.enterSent?.()) {
          pendingSendHandlesRef.current.delete(handle)
        }
      }
      settlePendingSends(() => onPendingSendAbandoned)
    },
    [settlePendingSends, onPendingSendAbandoned, targetPtyId, terminalTabId]
  )

  // An exited agent retires delayed writes too, or the shell would run them.
  const writesRetired =
    cardOwnership?.inputOwnedByCard === true || cardOwnership?.sendBlocked === true
  const onPendingSendRetired = cardOwnership?.onPendingSendRetired ?? onPendingSendCanceled
  // Card ownership makes a pending Enter an answer; retire it without typing a line-clear under the dialog. A send
  // whose Enter went out reached the agent: its own acknowledgment settles it.
  useLayoutEffect(() => {
    if (writesRetired) {
      settlePendingSends(
        (handle) => (handle.enterSent?.() ? undefined : onPendingSendRetired),
        true
      )
    }
  }, [writesRetired, onPendingSendRetired, settlePendingSends])

  return { cancelPendingSends, trackPendingSend }
}
