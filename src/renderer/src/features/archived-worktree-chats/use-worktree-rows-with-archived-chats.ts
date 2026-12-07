import { useEffect, useMemo } from 'react'
import { withKeyboardPreview } from '@/components/sidebar/worktree-list/navigation/use-keyboard'
import { useLineageRowProjection } from '@/components/sidebar/worktree-list/listing/lineage-row-projection'
import type { VirtualizedWorktreeViewportProps } from '@/components/sidebar/worktree-list/viewport/viewport-props'
import { useArchivedWorktreeChatsStore } from './archived-worktree-chats-store'
import { injectArchivedChatRows } from './inject-archived-chat-rows'

type PreviewArgs = Parameters<typeof withKeyboardPreview>[1]

export function useWorktreeRowsWithArchivedChats(
  props: VirtualizedWorktreeViewportProps,
  keyboardPreview: PreviewArgs,
  newCardStyle: boolean,
  newCardStyleV2: boolean
) {
  const entries = useArchivedWorktreeChatsStore((s) => s.entries)
  const expandedGroupKeys = useArchivedWorktreeChatsStore((s) => s.expandedGroupKeys)
  const hydrate = useArchivedWorktreeChatsStore((s) => s.hydrate)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  const { rowProps, renderRows } = useMemo(() => {
    const nextRowProps = withKeyboardPreview(props, keyboardPreview)
    const nextRenderRows = injectArchivedChatRows({
      rows: nextRowProps.rows,
      entries,
      expandedGroupKeys,
      groupBy: props.groupBy,
      collapsedGroups: props.collapsedGroups
    })
    return { rowProps: nextRowProps, renderRows: nextRenderRows }
  }, [entries, expandedGroupKeys, keyboardPreview, props])

  const lineage = useLineageRowProjection({
    ...rowProps,
    rows: renderRows,
    newCardStyle,
    newCardStyleV2
  })
  return { rowProps, renderRows, ...lineage }
}
