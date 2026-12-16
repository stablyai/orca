import { useContext, useEffect, useState } from 'react'
import type { NativeChatToolResultBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  isNativeChatToolOutputClipped,
  nativeChatToolFullPayload,
  nativeChatToolOutputPartialSizes
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-output'
import {
  MobileNativeChatItemSourceContext,
  readMobileNativeChatItem
} from '../projection/mobile-native-chat-item-read'

export type MobileNativeChatFullToolOutput = {
  text: string | null
  /** Set when even the host's reply was cut, so the sheet can say how much it shows. */
  partial: { shown: string; total: string } | null
  /** The whole output is still on its way; until then `text` is the clipped head. */
  loading: boolean
  /** `text` is the host's read, not the transcript's copy. */
  whole: boolean
  /** The read failed, so `text` is only the transcript's clipped head; reopening reads again. */
  headOnly: boolean
}

/** A step's whole output once its sheet opens: the transcript keeps only a clipped head of long ones. */
export function useMobileNativeChatFullToolOutput(
  body: NativeChatToolResultBlock | undefined,
  open: boolean
): MobileNativeChatFullToolOutput {
  const source = useContext(MobileNativeChatItemSourceContext)
  const [read, setRead] = useState<{
    body: NativeChatToolResultBlock
    full: { text: string; partial: MobileNativeChatFullToolOutput['partial'] } | null
  } | null>(null)
  const itemId = body?.fullOutputItemId
  const wanted =
    open &&
    body !== undefined &&
    itemId !== undefined &&
    source !== null &&
    isNativeChatToolOutputClipped(body, { expanded: false, fullLoaded: false })
  useEffect(() => {
    if (!wanted || !body || itemId === undefined || source === null) {
      return
    }
    let current = true
    const settle = (full: NonNullable<typeof read>['full']): void => {
      if (current) {
        setRead({ body, full })
      }
    }
    readMobileNativeChatItem(source, itemId)
      .then((item) => {
        const payload = item?.itemId === itemId ? nativeChatToolFullPayload(item.body) : null
        settle(
          payload
            ? { text: payload.head, partial: nativeChatToolOutputPartialSizes(payload) }
            : null
        )
      })
      // The clipped head stays shown; the sheet still says the rest exists.
      .catch(() => settle(null))
    return () => {
      current = false
      // A failed read is forgotten, so the next open reads again and copy waits for that read.
      setRead((held) => (held?.full === null ? null : held))
    }
  }, [wanted, body, itemId, source])
  const held = read?.body === body ? read : null
  return held?.full
    ? { ...held.full, loading: false, whole: true, headOnly: false }
    : {
        text: body?.output ?? null,
        partial: null,
        loading: wanted && held === null,
        whole: false,
        headOnly: wanted && held !== null
      }
}
