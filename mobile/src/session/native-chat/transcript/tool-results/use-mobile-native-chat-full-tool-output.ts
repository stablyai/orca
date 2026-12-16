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
}

/** A step's whole output once its sheet opens: the transcript keeps only a clipped head of long ones. */
export function useMobileNativeChatFullToolOutput(
  body: NativeChatToolResultBlock | undefined,
  open: boolean
): MobileNativeChatFullToolOutput {
  const source = useContext(MobileNativeChatItemSourceContext)
  const [full, setFull] = useState<{
    body: NativeChatToolResultBlock
    output: MobileNativeChatFullToolOutput
  } | null>(null)
  const itemId = body?.fullOutputItemId
  useEffect(() => {
    if (
      !open ||
      !body ||
      itemId === undefined ||
      source === null ||
      !isNativeChatToolOutputClipped(body, { expanded: false, fullLoaded: false })
    ) {
      return
    }
    let current = true
    readMobileNativeChatItem(source, itemId)
      .then((item) => {
        const payload = item?.itemId === itemId ? nativeChatToolFullPayload(item.body) : null
        if (current && payload) {
          setFull({
            body,
            output: { text: payload.head, partial: nativeChatToolOutputPartialSizes(payload) }
          })
        }
      })
      // The clipped head stays shown; the sheet still says the rest exists.
      .catch(() => {})
    return () => {
      current = false
    }
  }, [open, body, itemId, source])
  return full && full.body === body ? full.output : { text: body?.output ?? null, partial: null }
}
