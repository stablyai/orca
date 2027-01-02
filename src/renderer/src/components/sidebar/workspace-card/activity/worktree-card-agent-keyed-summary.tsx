import { useCallback, useMemo } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { useAgentPresentation } from './useWorktreeAgentRows'
import { createRootsUnreadSelector } from './worktree-card-agent-ack-inputs'
import { CompactAgentSummaryButton } from './worktree-card-compact-agents'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** The compact pill over a card's root agents, from keyed groups unless rows must regroup. */
export function KeyedSummary({
  worktreeId,
  executionHostId,
  roots,
  hostFiltered,
  expanded,
  onToggle
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  roots: readonly string[]
  hostFiltered: boolean
  expanded: boolean
  onToggle: () => void
}) {
  const t = useTranslate()
  const groups = useAgentPresentation(
    `groups\0${worktreeId}`,
    useCallback((p) => p.display.summary(worktreeId), [worktreeId])
  )
  const projection = useAppStoreKey('agentStatusByPaneKey', (status) => status.projection)
  const revision = useAgentPresentation(
    `list\0${worktreeId}`,
    useCallback((p) => p.revision(worktreeId), [worktreeId])
  )
  const selectUnread = useMemo(() => createRootsUnreadSelector(worktreeId), [worktreeId])
  // Same acknowledgement records the rows read, so the pill's unread count matches theirs.
  const unread = useAppStoreFields(
    ['agentStatusByPaneKey', 'acknowledgedAgentsByPaneKey'],
    (state) => selectUnread(state, roots)
  )
  const unreadByPaneKey = useMemo(
    () =>
      unread.some(Boolean)
        ? Object.fromEntries(roots.map((key, index) => [key, unread[index] ?? false]))
        : undefined,
    [roots, unread]
  )
  // Keyed groups cover the common case; unread or host-filtered roots regroup only this card.
  const perRow = hostFiltered || unreadByPaneKey !== undefined
  const rootRows = useMemo(
    () =>
      // The workspace revision moves with any of its rows, so the pill re-reads them only then.
      recomputeOn([revision], () =>
        perRow ? roots.flatMap((key) => projection.row(key) ?? []) : undefined
      ),
    [revision, perRow, projection, roots]
  )
  return (
    <CompactAgentSummaryButton
      agents={rootRows}
      groups={rootRows ? undefined : groups}
      executionHostId={executionHostId}
      unreadByPaneKey={unreadByPaneKey}
      subjectLabel={t('sidebar.agentSummary.agentCount', '{{count}} agents', {
        count: roots.length,
        defaultValue_one: '{{count}} agent'
      })}
      expanded={expanded}
      onToggle={onToggle}
    />
  )
}
