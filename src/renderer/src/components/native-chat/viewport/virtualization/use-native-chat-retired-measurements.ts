import { stageBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { useCallback, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { shallow } from '@/store/shallow'
import { nativeChatSlotKey } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { retainMeasuredRowSizes } from './use-native-chat-kept-row-sizes'

/** Compact retired measurement keys before capped-transcript churn accumulates material stale state. */
export const MAX_RETIRED_NATIVE_CHAT_MEASUREMENTS = 512

function createTranscriptKeySelector() {
  let committed: string[] = []
  return {
    select(slots: readonly NativeChatTranscriptSlot[]) {
      const keys = slots.map(nativeChatSlotKey)
      return shallow(committed, keys) ? committed : keys
    },
    commit(keys: string[]) {
      committed = keys
    }
  }
}

const FALLBACK_ROW_PX = 48

function initialEstimator(heights: number[]): (index: number) => number {
  return (index) => heights[index] ?? FALLBACK_ROW_PX
}

export function useNativeChatItemLayout(slots: readonly NativeChatTranscriptSlot[]): {
  keySlots: readonly NativeChatTranscriptSlot[]
  itemKeys: readonly string[]
  estimateSize: (index: number) => number
} {
  const keySlots = stageBesideStreamedText(slots)
  const keys = useMemo(() => createTranscriptKeySelector(), [])
  const itemKeys = useMemo(() => keys.select(keySlots), [keySlots, keys])
  // Hidden Activity trees commit without layout effects. Abandoned renders must never replace the keys.
  useInsertionEffect(() => keys.commit(itemKeys), [itemKeys, keys])
  // The virtualizer keeps its first options for life. Only the initial estimator needs a detached height snapshot.
  const [initial] = useState(
    () => new WeakMap([[slots, initialEstimator(slots.map((slot) => slot.estimatedHeight))]])
  )
  const estimateSize = useCallback(
    (index: number) => slots[index]?.estimatedHeight ?? FALLBACK_ROW_PX,
    [slots]
  )
  return { keySlots, itemKeys, estimateSize: initial.get(slots) ?? estimateSize }
}

/** Drop the measurements of rows that left the transcript once enough of them pile up. */
export function useNativeChatRetiredMeasurements({
  itemKeys,
  virtualizer,
  transcriptKey
}: {
  itemKeys: readonly string[]
  virtualizer: Virtualizer<HTMLDivElement, Element>
  transcriptKey?: string
}): void {
  const previousTranscriptKeyRef = useRef(transcriptKey)
  const previousMeasurementKeysRef = useRef(itemKeys)
  const retiredMeasurementCountRef = useRef(0)
  useLayoutEffect(() => {
    const previousKeys = previousMeasurementKeysRef.current
    previousMeasurementKeysRef.current = itemKeys
    if (previousTranscriptKeyRef.current !== transcriptKey) {
      previousTranscriptKeyRef.current = transcriptKey
      retiredMeasurementCountRef.current = 0
      return
    }
    // Appends retire no rows and need no full-transcript set.
    if (previousKeys === itemKeys || previousKeys.every((key, index) => itemKeys[index] === key)) {
      return
    }
    const currentKeys = new Set(itemKeys)
    const retired = new Set<string>()
    for (const key of previousKeys) {
      if (!currentKeys.has(key)) {
        retired.add(key)
        if (
          retired.size + retiredMeasurementCountRef.current >=
          MAX_RETIRED_NATIVE_CHAT_MEASUREMENTS
        ) {
          break
        }
      }
    }
    retiredMeasurementCountRef.current += retired.size
    if (retiredMeasurementCountRef.current < MAX_RETIRED_NATIVE_CHAT_MEASUREMENTS) {
      return
    }

    for (const key of virtualizer.itemSizeCache.keys()) {
      if (typeof key !== 'string' || !currentKeys.has(key)) {
        virtualizer.itemSizeCache.delete(key)
      }
    }
    retainMeasuredRowSizes(virtualizer, currentKeys)
    retiredMeasurementCountRef.current = 0
  }, [itemKeys, transcriptKey, virtualizer])
}
