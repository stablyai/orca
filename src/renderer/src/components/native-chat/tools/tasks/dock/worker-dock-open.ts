import { useRef, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { openOrchestrationCrewAgent } from '@/lib/agent-session/open/open-agent-message-sender'
import { translate } from '@/i18n/i18n'
import type { WorkerDockElsewhereEntry } from '#shared/orchestration/dock/worker-dock'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkerDockRowView } from './WorkerDockRow'

export type WorkerDockRowEnding = 'finished' | 'failed' | 'unexpected'

export type WorkerDockExpandedDetail = {
  id: string
  dispatchId: string
  settlement: string | null
  ending: WorkerDockRowEnding
  reason: string | null
  /** Monotonic per user expand so scroll-into-view runs once, not on virtualized remounts. */
  seq: number
  showFull: boolean
  opener: HTMLElement | null
  onToggleFull: () => void
  onRetry: (row: WorkerDockRowView) => void
}

type StoredDetail = Omit<WorkerDockExpandedDetail, 'onToggleFull' | 'onRetry'>

/** How the row's worker ended, or null while it may still run. 'saving' is a worker that succeeded
 *  and whose report is still being stored; an unsettled 'unexpected' row is a live worker whose
 *  session dropped, not one that ended. */
export function workerDockRowEnding(row: WorkerDockRowView): WorkerDockRowEnding | null {
  if (row.state === 'failed') {
    return 'failed'
  }
  if (row.state === 'unexpected' && row.settlement) {
    return 'unexpected'
  }
  return row.retired || row.state === 'saving' ? 'finished' : null
}

/** Opens a tray row's worker; a worker that can't be opened says why in a toast. A worker that has
 *  ended (finished, failed, or stopped unexpectedly) opens its chat when one is left; when its host
 *  has nothing to open (one that never started, a closed terminal) it calls `onEndedNothingToOpen`
 *  so the row can expand in place. */
function openWorkerDockRow(
  row: WorkerDockRowView,
  target: RuntimeClientTarget,
  opensChats: boolean,
  onEndedNothingToOpen?: (row: WorkerDockRowView, ending: WorkerDockRowEnding) => void
): void {
  const ended = workerDockRowEnding(row)
  if (!opensChats) {
    if (ended) {
      onEndedNothingToOpen?.(row, ended)
    }
    return
  }
  void openOrchestrationCrewAgent(
    {
      partyKey: row.id,
      role: 'worker',
      label: row.name,
      agentKind: 'unknown',
      status: row.state,
      openTarget: { kind: 'dispatch', address: `dispatch:${row.dispatchId}` }
    },
    target,
    ended && onEndedNothingToOpen ? { ended: () => onEndedNothingToOpen(row, ended) } : undefined
  )
}

/** Tracks the ended row expanded inline when its host has no chat to open; ignores late host
 *  answers after the tray closes or another row is pressed, and clears when the row leaves or its
 *  dispatch/settlement changes. */
export function useWorkerDockExpandedDetail({
  expanded,
  target,
  opensChats = true,
  resolveRow
}: {
  expanded: boolean
  target: RuntimeClientTarget
  /** False for a team Member, whose host opens no worker: an ended row expands, a running one stays. */
  opensChats?: boolean
  resolveRow: (id: string) => { row: WorkerDockRowView; reasonCurrent: boolean } | undefined
}) {
  const [detail, setDetail] = useState<StoredDetail | null>(null)
  const requestSeq = useRef(0)
  const isExpanded = useLatestHandler(() => expanded)
  const resolved = expanded && detail ? resolveRow(detail.id)?.row : undefined
  const valid =
    detail &&
    resolved &&
    resolved.dispatchId === detail.dispatchId &&
    resolved.settlement === detail.settlement
      ? detail
      : null
  const openRow = (pressed: WorkerDockRowView, opener: HTMLElement | null) => {
    const seq = ++requestSeq.current
    const live = resolveRow(pressed.id)
    const row = live?.row ?? pressed
    const openTargetRow = live && !live.reasonCurrent ? { ...row, reason: null } : row
    openWorkerDockRow(openTargetRow, target, opensChats, (endedRow, ending) => {
      if (seq !== requestSeq.current || !isExpanded()) {
        return
      }
      setDetail({
        id: endedRow.id,
        dispatchId: endedRow.dispatchId,
        settlement: endedRow.settlement,
        ending,
        reason: endedRow.reason,
        seq,
        showFull: false,
        opener
      })
    })
  }
  const openOrToggle = useLatestHandler((pressed: WorkerDockRowView, opener?: HTMLElement) => {
    if (valid?.id === pressed.id) {
      requestSeq.current++
      setDetail(null)
      return
    }
    openRow(pressed, opener ?? null)
  })
  const retryOpen = useLatestHandler((pressed: WorkerDockRowView) =>
    openRow(pressed, valid?.opener ?? null)
  )
  const toggleFull = useLatestHandler(() =>
    setDetail((current) => (current ? { ...current, showFull: !current.showFull } : null))
  )
  const clear = () => {
    requestSeq.current++
    setDetail(null)
  }
  const active: WorkerDockExpandedDetail | null = valid
    ? { ...valid, onToggleFull: toggleFull, onRetry: retryOpen }
    : null
  return { active, clear, openOrToggle }
}

/** Opens the chat an Other chats row counts work in; one whose place is unknown says so in a toast. */
export function openWorkerDockElsewhere(
  entry: WorkerDockElsewhereEntry,
  target: RuntimeClientTarget
): void {
  void openOrchestrationCrewAgent(
    {
      partyKey: `elsewhere:${entry.source}`,
      role: 'worker',
      label:
        entry.title?.trim() ||
        translate('components.native-chat.workerDock.untitledChat', 'Untitled chat'),
      agentKind: 'unknown',
      status: 'running',
      ...(entry.workspaceId
        ? {
            openTarget: {
              kind: 'chat' as const,
              worktreeId: entry.workspaceId,
              sessionId: entry.sessionId
            }
          }
        : {})
    },
    target
  )
}
