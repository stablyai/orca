import { useEffect, useMemo, useState } from 'react'
import {
  isAgentJournalCursor,
  type AgentJournalCursor
} from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isAdmissibleAgentSessionContextUsage } from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage-schema'
import type {
  AgentSessionContextUsage,
  AgentSessionContextUsageObservation
} from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { useAppStore } from '@/store'
import {
  journalCacheKey,
  readJournalData,
  saveJournalData
} from '../session/structured/read/structured-session-journal-cache'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  selectStructuredAgentSessionContextUsage,
  type StructuredAgentContextUsage
} from '../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'

type ObservedUsage = AgentSessionContextUsageObservation & { observedCursor: AgentJournalCursor }

function usageEpochKey(key: string, epoch: string): string {
  return JSON.stringify([key, epoch])
}

function isObservedUsage(value: unknown): value is ObservedUsage {
  return (
    !!value &&
    typeof value === 'object' &&
    'observedCursor' in value &&
    isAgentJournalCursor(value.observedCursor) &&
    'current' in value &&
    isAdmissibleAgentSessionContextUsage(value.current) &&
    !!(value.current.used || value.current.window) &&
    (!('contextFloor' in value) ||
      (isAgentJournalCursor(value.contextFloor) &&
        value.contextFloor.epoch === value.observedCursor.epoch &&
        value.contextFloor.sequence <= value.observedCursor.sequence))
  )
}

export function useSessionContextUsage(
  source: {
    journalItems: readonly AgentJournalRenderItem[]
    liveContextUsage?: AgentSessionContextUsage | null
  },
  support: AgentSessionContextUsageObservation | null | undefined,
  cursor: AgentJournalCursor | null,
  { target, sessionId }: { target: RuntimeClientTarget; sessionId: string }
): StructuredAgentContextUsage | null {
  const rows = rowsBesideStreamedText(source.journalItems)
  const key = useAppStore((state) => journalCacheKey(state, target, sessionId))
  const epoch = cursor?.epoch
  const answered =
    support !== undefined &&
    (!support?.observedCursor || !epoch || support.observedCursor.epoch === epoch)
  const [saved, setSaved] = useState<{ key: string; report: ObservedUsage } | null>(null)
  useEffect(() => {
    if (!key || !epoch || answered) {
      return undefined
    }
    let active = true
    void readJournalData('usage', usageEpochKey(key, epoch))
      .then((report) => report ?? readJournalData('usage', key))
      .then((report) => {
        if (active && isObservedUsage(report) && report.observedCursor.epoch === epoch) {
          setSaved({ key, report })
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [key, epoch, answered])
  useEffect(() => {
    if (key && isObservedUsage(support)) {
      const storageKey = usageEpochKey(key, support.observedCursor.epoch)
      void saveJournalData('usage', storageKey, support, support.observedCursor).catch(() => {})
    }
  }, [key, support])
  const restored =
    saved &&
    saved.key === key &&
    saved.report.observedCursor.epoch === cursor?.epoch &&
    saved.report.observedCursor.sequence === cursor.sequence
      ? saved.report
      : undefined
  const wholeJournal = answered ? (support ?? undefined) : restored
  return useMemo(
    () =>
      selectStructuredAgentSessionContextUsage(rows, wholeJournal, epoch, source.liveContextUsage),
    [rows, wholeJournal, epoch, source.liveContextUsage]
  )
}
