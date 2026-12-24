import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { NativeChatToolResultBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatToolFullPayload,
  nativeChatToolOutputPartialSizes
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-output'
import type { MobileNativeChatVisualSource } from '../../visual/mobile-native-chat-visual-read'
import {
  MobileNativeChatItemSourceContext,
  readMobileNativeChatItem
} from '../projection/mobile-native-chat-item-read'

export type MobileNativeChatToolOutputStatus = 'running' | 'done' | 'failed' | 'stopped' | null

export type MobileNativeChatFullToolOutput = {
  text: string | null
  /** Set when even the host's reply was cut, so the sheet can say how much it shows. */
  partial: { shown: string; total: string } | null
  /** The whole output is still on its way; until then `text` is the clipped head. */
  loading: boolean
  /** `text` is the host's read, not the transcript's copy. */
  whole: boolean
  /** The read failed, so `text` is only the transcript's clipped head; retry or reopen reads again. */
  headOnly: boolean
  /** Retries a failed host read into this shared state so display and Copy output stay in sync. */
  retry: () => void
}

type FullOutputTarget = {
  client: MobileNativeChatVisualSource['client']
  sessionId: string
  itemId: string
  output: string
  isError: boolean
  stepStatus: MobileNativeChatToolOutputStatus
}

type ReadState = {
  target: FullOutputTarget
  status: 'loaded' | 'failed'
  full: { text: string; partial: MobileNativeChatFullToolOutput['partial'] } | null
}

function sameTarget(a: FullOutputTarget | null, b: FullOutputTarget): boolean {
  return (
    a !== null &&
    a.client === b.client &&
    a.sessionId === b.sessionId &&
    a.itemId === b.itemId &&
    a.output === b.output &&
    a.isError === b.isError &&
    a.stepStatus === b.stepStatus
  )
}

/** A step's whole output once its sheet opens: the transcript keeps only a clipped head of long ones. */
export function useMobileNativeChatFullToolOutput(
  body: NativeChatToolResultBlock | undefined,
  open: boolean,
  stepStatus: MobileNativeChatToolOutputStatus = null
): MobileNativeChatFullToolOutput {
  const source = useContext(MobileNativeChatItemSourceContext)
  const client = source?.client ?? null
  const sessionId = source?.sessionId ?? null
  const itemId = body?.fullOutputItemId
  const output = body?.output ?? ''
  const isError = body?.isError === true
  const canRead = itemId !== undefined && client !== null && sessionId !== null
  const wanted = open && canRead

  const [attempt, setAttempt] = useState(0)
  const [read, setRead] = useState<ReadState | null>(null)
  const loadedTarget = useRef<FullOutputTarget | null>(null)
  const inFlight = useRef(false)

  useEffect(() => {
    if (!wanted || client === null || sessionId === null || itemId === undefined) {
      return
    }
    const target: FullOutputTarget = { client, sessionId, itemId, output, isError, stepStatus }
    if (sameTarget(loadedTarget.current, target)) {
      return
    }
    loadedTarget.current = null
    let current = true
    inFlight.current = true
    readMobileNativeChatItem({ client, sessionId }, itemId)
      .then((item) => {
        if (!current) {
          return
        }
        const payload = item?.itemId === itemId ? nativeChatToolFullPayload(item.body) : null
        if (payload) {
          loadedTarget.current = target
          setRead({
            target,
            status: 'loaded',
            full: {
              text: payload.head,
              partial: nativeChatToolOutputPartialSizes(payload)
            }
          })
          return
        }
        setRead((held) =>
          held && sameTarget(held.target, target) && held.status === 'loaded'
            ? held
            : { target, status: 'failed', full: null }
        )
      })
      // The clipped head stays shown; the sheet still says the rest exists.
      .catch(() => {
        if (!current) {
          return
        }
        setRead((held) =>
          held && sameTarget(held.target, target) && held.status === 'loaded'
            ? held
            : { target, status: 'failed', full: null }
        )
      })
      .finally(() => {
        if (current) {
          inFlight.current = false
        }
      })
    return () => {
      current = false
      inFlight.current = false
      // A failed read is forgotten on close/key change so the next open reads again and copy waits.
      setRead((held) => (held?.status === 'failed' ? null : held))
    }
  }, [wanted, client, sessionId, itemId, output, isError, stepStatus, attempt])

  const retry = useCallback(() => {
    if (!wanted || inFlight.current) {
      return
    }
    if (
      client !== null &&
      sessionId !== null &&
      itemId !== undefined &&
      sameTarget(loadedTarget.current, { client, sessionId, itemId, output, isError, stepStatus })
    ) {
      return
    }
    setRead((held) => (held?.status === 'failed' ? null : held))
    setAttempt((count) => count + 1)
  }, [wanted, client, sessionId, itemId, output, isError, stepStatus])

  const matched =
    read !== null &&
    client !== null &&
    sessionId !== null &&
    itemId !== undefined &&
    sameTarget(read.target, { client, sessionId, itemId, output, isError, stepStatus })
      ? read
      : null

  if (matched?.status === 'loaded' && matched.full) {
    return { ...matched.full, loading: false, whole: true, headOnly: false, retry }
  }
  return {
    text: body?.output ?? null,
    partial: null,
    loading: wanted && matched === null,
    whole: false,
    headOnly: wanted && matched?.status === 'failed',
    retry
  }
}
