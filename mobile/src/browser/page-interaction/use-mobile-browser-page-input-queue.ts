import { useCallback, useEffect, useMemo, useRef } from 'react'
import { CLIPBOARD_TEXT_WRITE_MAX_BYTES } from '../../../../src/shared/clipboard/clipboard-text'

/** One text insertion step, optionally guarded by tap-time freshness and host URL match. */
export type PageTextStep = {
  text: string
  /** Optional tap-time guard; if it returns false before dispatch, the step is dropped without sending. */
  shouldSend?: () => boolean
  /** Optional host-side URL assertion checked before inserting each chunk. */
  expectUrl?: string
}

/** One thing the user does to the page: type text, press a key, or (any other command) tap. */
export type PageInputStep = PageTextStep | { key: string } | { run: () => Promise<unknown> }
type QueuedPageInput = PageInputStep & { settle: (delivered: boolean) => void }

export type MobileBrowserPageInput = {
  /** Resolves false when any of the steps didn't reach the page. */
  queue: (steps: readonly PageInputStep[]) => Promise<boolean>
  /** Called as a tap or navigation is queued, since each may move the page's focus to another field. */
  onFocusMove: (listener: () => void) => () => void
  /** Settles and removes queued guarded text steps whose shouldSend guard now returns false. */
  pruneStaleSteps: () => void
}

type PageInputSenders = {
  sendText: (text: string, options?: { expectUrl?: string }) => Promise<boolean>
  sendKeypress: (key: string) => Promise<boolean>
  mountedRef: { current: boolean }
}

/**
 * Typing and taps go to the page one at a time and in order: a tap on the next field must not land
 * before the text still being typed into this one.
 */
export function useMobileBrowserPageInputQueue({
  sendText,
  sendKeypress,
  mountedRef
}: PageInputSenders): MobileBrowserPageInput {
  const inputQueueRef = useRef<{ steps: QueuedPageInput[]; pumping: boolean }>({
    steps: [],
    pumping: false
  })
  const focusListenersRef = useRef(new Set<() => void>())
  const sendersRef = useRef({ sendText, sendKeypress })
  useEffect(() => {
    sendersRef.current = { sendText, sendKeypress }
  }, [sendKeypress, sendText])

  const pumpPageInput = useCallback(async () => {
    const queue = inputQueueRef.current
    if (queue.pumping) {
      return
    }
    queue.pumping = true
    try {
      for (let step = queue.steps.shift(); step; step = queue.steps.shift()) {
        if (!mountedRef.current) {
          step.settle(false)
          continue
        }
        if ('run' in step) {
          await step.run()
          step.settle(true)
          continue
        }
        if ('text' in step && step.shouldSend && !step.shouldSend()) {
          step.settle(false)
          continue
        }
        const delivered =
          'text' in step
            ? await sendersRef.current.sendText(
                step.text,
                step.expectUrl !== undefined ? { expectUrl: step.expectUrl } : undefined
              )
            : await sendersRef.current.sendKeypress(step.key)
        step.settle(delivered)
        // The page no longer matches what was typed after it; drop the rest instead of typing it out of place.
        if (!delivered) {
          queue.steps = queue.steps.filter((next) => {
            if ('run' in next) {
              return true
            }
            next.settle(false)
            return false
          })
        }
      }
    } finally {
      queue.pumping = false
    }
  }, [mountedRef])

  const pruneStaleSteps = useCallback(() => {
    const queue = inputQueueRef.current
    queue.steps = queue.steps.filter((step) => {
      if ('text' in step && step.shouldSend && !step.shouldSend()) {
        step.settle(false)
        return false
      }
      return true
    })
  }, [])

  const queuePageInput = useCallback(
    (steps: readonly PageInputStep[]): Promise<boolean> => {
      const queue = inputQueueRef.current
      const settled = steps.map((step) => {
        if ('run' in step) {
          for (const listener of focusListenersRef.current) {
            listener()
          }
        }
        const last = queue.steps.at(-1)
        // Text typed while a send is in flight joins the next send, bounded to <= CLIPBOARD_TEXT_WRITE_MAX_BYTES.
        if (
          'text' in step &&
          last &&
          'text' in last &&
          !step.shouldSend &&
          !last.shouldSend &&
          step.expectUrl === undefined &&
          last.expectUrl === undefined &&
          (last.text.length + step.text.length) * 3 <= CLIPBOARD_TEXT_WRITE_MAX_BYTES
        ) {
          last.text += step.text
          const settleLast = last.settle
          return new Promise<boolean>((resolve) => {
            last.settle = (delivered) => {
              settleLast(delivered)
              resolve(delivered)
            }
          })
        }
        return new Promise<boolean>((resolve) => {
          queue.steps.push({ ...step, settle: resolve })
        })
      })
      void pumpPageInput()
      return Promise.all(settled).then((results) => results.every(Boolean))
    },
    [pumpPageInput]
  )

  return useMemo(
    () => ({
      queue: queuePageInput,
      onFocusMove: (listener: () => void) => {
        focusListenersRef.current.add(listener)
        return () => {
          focusListenersRef.current.delete(listener)
        }
      },
      pruneStaleSteps
    }),
    [pruneStaleSteps, queuePageInput]
  )
}
