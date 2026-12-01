import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isAdmissibleAgentSessionContextUsage } from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage-schema'
import { useAppStore } from '@/store'
import {
  journalCacheKey,
  readJournalData,
  saveJournalData
} from '../session/structured/read/structured-session-journal-cache'
import { useMemo, useEffect, useState } from 'react'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionOptionsResult } from '../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import {
  selectStructuredAgentSessionContextUsage,
  type StructuredAgentContextUsage
} from '../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'

/** Older hosts send no whole-journal answer, which leaves the loaded window's facts unchanged. */
export function useSessionContextUsage(
  journalItems: readonly AgentJournalRenderItem[],
  support: AgentSessionOptionsResult['contextUsage'] | null,
  cursor: AgentJournalCursor | null,
  { target, sessionId }: { target: RuntimeClientTarget; sessionId: string }
): StructuredAgentContextUsage | null {
  // Usage never reads reply text, so a streaming reply keeps the memo.
  const rows = rowsBesideStreamedText(journalItems)
  const answered = support !== undefined
  const key = useAppStore((state) => journalCacheKey(state, target, sessionId))
  const epoch = cursor?.epoch
  const sequence = cursor?.sequence
  const [saved, setSaved] = useState<{
    key: string
    epoch: string
    sequence: number
    support: AgentSessionOptionsResult['contextUsage']
  } | null>(null)
  useEffect(() => {
    if (!key || answered) {
      return undefined
    }
    let active = true
    void readJournalData('usage', key)
      .then((value) => {
        if (
          !active ||
          !value ||
          typeof value !== 'object' ||
          !('epoch' in value) ||
          typeof value.epoch !== 'string' ||
          !('sequence' in value) ||
          typeof value.sequence !== 'number' ||
          !('floor' in value) ||
          typeof value.floor !== 'number' ||
          !('current' in value) ||
          !isAdmissibleAgentSessionContextUsage(value.current)
        ) {
          return
        }
        setSaved({
          key,
          epoch: value.epoch,
          sequence: value.sequence,
          support: {
            current: value.current,
            contextFloor: { epoch: value.epoch, sequence: value.floor }
          }
        })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [key, answered])
  useEffect(() => {
    if (!key || !epoch || sequence === undefined || !answered) {
      return undefined
    }
    // Coalesce a streaming turn's cursor advances, retaining the last accepted whole-journal answer.
    const timer = setTimeout(() => {
      const floor = support?.contextFloor
      void saveJournalData('usage', key, {
        epoch,
        sequence,
        floor: floor?.epoch === epoch ? floor.sequence : 0,
        current: support?.current ?? {}
      }).catch(() => {})
    }, 300)
    return () => clearTimeout(timer)
  }, [key, answered, epoch, sequence, support])
  const restored =
    saved && saved.key === key && saved.epoch === epoch && saved.sequence === sequence
      ? saved.support
      : undefined
  const facts = answered ? (support ?? undefined) : restored
  return useMemo(
    () => selectStructuredAgentSessionContextUsage(rows, facts, epoch),
    [rows, facts, epoch]
  )
}
