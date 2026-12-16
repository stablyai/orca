import { useContext, useEffect, useState } from 'react'
import type { NativeChatToolResultBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  isNativeChatToolOutputClipped,
  nativeChatToolFullPayload
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-output'
import {
  MobileNativeChatItemSourceContext,
  readMobileNativeChatItem
} from '../projection/mobile-native-chat-item-read'

/** A step's whole output once its sheet opens: the transcript keeps only a clipped head of long ones. */
export function useMobileNativeChatFullToolOutput(
  body: NativeChatToolResultBlock | undefined,
  open: boolean
): string | null {
  const source = useContext(MobileNativeChatItemSourceContext)
  const [full, setFull] = useState<{ body: NativeChatToolResultBlock; text: string } | null>(null)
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
          setFull({ body, text: payload.head })
        }
      })
      // The clipped head stays shown; the sheet still says the rest exists.
      .catch(() => {})
    return () => {
      current = false
    }
  }, [open, body, itemId, source])
  return full && full.body === body ? full.text : (body?.output ?? null)
}
