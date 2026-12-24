import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentSessionRewindCheckpointAvailability } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type {
  AgentSessionRewindConfirmAnswer,
  AgentSessionRewindSurface
} from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'

export type MobileNativeChatRewindDialogState =
  | { kind: 'confirm' }
  | { kind: 'confirm-files'; availability: 'checking' | AgentSessionRewindCheckpointAvailability }
  | { kind: 'notice'; message: string }

/** Holds desktop's Rewind question above the rows, so a recycled row can't strand it. */
export function useMobileNativeChatRewindDialog(
  rewind: AgentSessionRewindSurface | undefined,
  unavailableMessage?: string
): {
  openRewind: (itemId: string) => void
  dialog: MobileNativeChatRewindDialogState | null
  close: (answer: AgentSessionRewindConfirmAnswer) => void
} {
  // Read through a ref: the surface changes as the transcript streams, the opener must not.
  const latest = useRef({ rewind, unavailableMessage })
  useLayoutEffect(() => {
    latest.current = { rewind, unavailableMessage }
  }, [rewind, unavailableMessage])
  const [dialog, setDialog] = useState<MobileNativeChatRewindDialogState | null>(null)
  const answer = useRef<((choice: AgentSessionRewindConfirmAnswer) => void) | null>(null)
  const checkAbort = useRef<AbortController | null>(null)
  const close = useCallback((choice: AgentSessionRewindConfirmAnswer) => {
    checkAbort.current?.abort()
    checkAbort.current = null
    answer.current?.(choice)
    answer.current = null
    setDialog(null)
  }, [])
  // A chat closed mid-question cancels, so the rewind's single-flight hold is released.
  useEffect(
    () => () => {
      checkAbort.current?.abort()
      checkAbort.current = null
      answer.current?.({ confirmed: false })
    },
    []
  )
  const openRewind = useCallback((itemId: string) => {
    const { rewind: surface, unavailableMessage: unavailable } = latest.current
    if (!surface) {
      if (unavailable) {
        setDialog({ kind: 'notice', message: unavailable })
      }
      return
    }
    if (surface.disabledReason) {
      setDialog({ kind: 'notice', message: surface.disabledReason })
      return
    }
    const { checkCheckpoint } = surface
    void surface.request(
      itemId,
      () =>
        new Promise<AgentSessionRewindConfirmAnswer>((resolve) => {
          answer.current = resolve
          if (!checkCheckpoint) {
            setDialog({ kind: 'confirm' })
            return
          }
          checkAbort.current?.abort()
          const controller = new AbortController()
          checkAbort.current = controller
          setDialog({ kind: 'confirm-files', availability: 'checking' })
          void checkCheckpoint(itemId, controller.signal)
            .then((availability) => {
              if (!controller.signal.aborted) {
                setDialog({ kind: 'confirm-files', availability })
              }
            })
            .catch(() => {
              if (!controller.signal.aborted) {
                setDialog({
                  kind: 'confirm-files',
                  availability: { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
                })
              }
            })
        })
    )
  }, [])
  return { openRewind, dialog, close }
}
