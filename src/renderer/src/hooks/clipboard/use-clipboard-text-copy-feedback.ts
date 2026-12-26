import { useCallback, useEffect, useRef, useState } from 'react'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'

export type ClipboardTextCopyStatus = 'idle' | 'copied' | 'failed'

const FEEDBACK_MS = 1500

type Feedback = {
  id: number
  text: string
  status: Exclude<ClipboardTextCopyStatus, 'idle'>
}

export type ClipboardCopyOptions = {
  writeText?: (text: string) => Promise<boolean>
  onCopyError?: (error: unknown) => void
}

async function writeClipboardText(text: string): Promise<boolean> {
  await window.api.ui.writeClipboardText(text)
  return true
}

/** Show brief feedback only for the latest write to the current control. */
export function useClipboardTextCopyFeedback(
  text: string,
  { writeText = writeClipboardText, onCopyError }: ClipboardCopyOptions = {}
): {
  canCopy: boolean
  copyText: () => Promise<boolean>
  status: ClipboardTextCopyStatus
  feedbackId: number | undefined
} {
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const writes = useRef({ latest: 0 })
  const canCopy = text.trim().length > 0
  if (feedback && feedback.text !== text) {
    setFeedback(null)
  }
  const status = feedback?.status ?? 'idle'

  useEffect(() => {
    const scope = writes.current
    return () => {
      scope.latest++
    }
  }, [text])

  useEffect(() => {
    if (!feedback) {
      return
    }
    const timer = window.setTimeout(() => setFeedback(null), FEEDBACK_MS)
    return () => window.clearTimeout(timer)
  }, [feedback])

  const copyText = useCallback(async (): Promise<boolean> => {
    if (!canCopy) {
      return false
    }
    const current = ++writes.current.latest
    let copied = false
    try {
      copied = await writeText(text)
    } catch (error) {
      // A newer copy replaced this pending write: stay quiet instead of showing a failure.
      if (isSupersededClipboardWriteError(error)) {
        return false
      }
      if (current !== writes.current.latest) {
        return false
      }
      onCopyError?.(error)
    }
    if (current === writes.current.latest) {
      setFeedback({ id: current, text, status: copied ? 'copied' : 'failed' })
    }
    return copied
  }, [canCopy, onCopyError, text, writeText])

  return { canCopy, copyText, status, feedbackId: feedback?.id }
}
