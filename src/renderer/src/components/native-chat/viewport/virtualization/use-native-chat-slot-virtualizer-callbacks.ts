import { useCallback, useMemo } from 'react'
import { nativeChatSlotKey } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { stageBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'

export function useStableSlotVirtualizerCallbacks(
  slots: readonly NativeChatTranscriptSlot[],
  fallbackRowPx: number
) {
  // Keep measured offsets through content-only growth to preserve the end anchor; rebuild only on structural changes.
  const keySlots = stageBesideStreamedText(slots)
  const encodedItemKeys = useMemo(() => keySlots.map(nativeChatSlotKey).join('\0'), [keySlots])
  const itemKeys = useMemo(
    () => (encodedItemKeys.length > 0 ? encodedItemKeys.split('\0') : []),
    [encodedItemKeys]
  )
  // Depend on keySlots (not live streaming slots) so estimateSize stays stable across 60ms prose frames while staying synchronous on structural changes.
  const estimateSize = useCallback(
    (index: number) => keySlots[index]?.estimatedHeight ?? fallbackRowPx,
    [keySlots, fallbackRowPx]
  )
  const getItemKey = useCallback((index: number) => itemKeys[index] ?? index, [itemKeys])
  return { keySlots, itemKeys, estimateSize, getItemKey }
}
