import { useEffect, useRef, useState } from 'react'
import { useDroppable } from '@dnd-kit/core'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Pencil,
  Ungroup,
  X
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { TAB_COLOR_PALETTE } from '../../../../../shared/workspace-layout/tab-groups/tab-colors'
import { normalizeTabClusterName } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { tabClusterMemberIds } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'
import type { TabClusterHead } from '../model/tab-bar-cluster-rows'
import { useBulkTabCloseConfirmation } from '../../terminal/tab-lifecycle/use-bulk-tab-close-confirmation'
import { findGroupForTab, findTabAndWorktree } from '../../../store/slices/tabs/tab-group-state'

type TabClusterChipProps = {
  /** A member tab that routes cluster commands to the right split partition. */
  anchorTabId: string
  worktreeId: string
  groupId: string
  head: TabClusterHead
  /** The chip stands in for the whole collapsed run and owns the anchor's strip slot. */
  slot?: boolean
}

/** Chrome-style group pill: collapse/expand, rename, recolor, ungroup and close. */
export default function TabClusterChip({
  anchorTabId,
  worktreeId,
  groupId,
  head,
  slot = false
}: TabClusterChipProps): React.JSX.Element {
  const t = useTranslate()
  const confirmBulkClose = useBulkTabCloseConfirmation()
  const { cluster, memberIds, anchorOnly } = head
  const { setNodeRef: setDropNodeRef, isOver } = useDroppable({
    id: `tab-cluster:${cluster.id}`,
    data: {
      kind: 'tab-cluster',
      worktreeId,
      groupId,
      clusterId: cluster.id,
      lastTabId: memberIds.at(-1) ?? null,
      cluster
    }
  })
  // A collapsed group holding the active tab renders expanded, but keeps its stored collapse state.
  const collapsed = anchorOnly
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(cluster.name)
  const editingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const renameAfterMenuCloseRef = useRef(false)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  function toggleCollapsed(): void {
    useAppStore.getState().toggleTabClusterCollapsed(anchorTabId)
  }

  function moveCluster(direction: -1 | 1): void {
    const state = useAppStore.getState()
    const found = findTabAndWorktree(state.unifiedTabsByWorktree, anchorTabId)
    if (!found) {
      return
    }
    const group = findGroupForTab(state.groupsByWorktree, found.worktreeId, found.tab.groupId)
    if (!group) {
      return
    }
    const members = tabClusterMemberIds(
      group.tabOrder,
      state.unifiedTabsByWorktree[found.worktreeId] ?? [],
      cluster.id
    )
    const start = group.tabOrder.indexOf(members[0]!)
    const remaining = group.tabOrder.length - members.length
    const index = Math.max(0, Math.min(remaining, start + direction))
    if (index !== start) {
      state.moveTabCluster(anchorTabId, index)
    }
  }

  function startRename(): void {
    setDraft(cluster.name)
    editingRef.current = true
    setEditing(true)
  }

  function finishRename(commit: boolean): void {
    if (!editingRef.current) {
      return
    }
    editingRef.current = false
    setEditing(false)
    if (!commit) {
      return
    }
    const name = normalizeTabClusterName(draft)
    if (name === null || name === cluster.name) {
      return
    }
    useAppStore.getState().updateTabCluster(anchorTabId, { name })
  }

  const body = (
    <span className="flex min-w-0 items-center gap-1">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: cluster.color }}
      />
      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          aria-label={t('components.tab.bar.TabClusterChip.rename', 'Rename group')}
          className="h-5 w-24 min-w-0 rounded-sm border border-border bg-background px-1 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => finishRename(true)}
          onKeyDown={(event) => {
            if (isImeOwnedKeyboardEvent(event)) {
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              finishRename(true)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              finishRename(false)
            }
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        />
      ) : (
        <span className="truncate font-medium">{cluster.name}</span>
      )}
      <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
        {memberIds.length}
      </span>
      {collapsed ? (
        <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      ) : (
        <ChevronDown aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      )}
    </span>
  )

  return (
    <span
      ref={setDropNodeRef}
      data-tab-cluster-chip={cluster.id}
      data-tab-cluster-drop-target=""
      data-collapsed={collapsed ? 'true' : 'false'}
      className={`group/cluster inline-flex h-6 max-w-[220px] shrink-0 items-center gap-0.5 rounded-md border px-1 text-xs ${
        slot ? '' : 'mx-0.5'
      } ${isOver ? 'ring-2 ring-ring ring-offset-1 ring-offset-background' : ''}`}
      style={{
        borderColor: `${cluster.color}66`,
        backgroundColor: `${cluster.color}1f`
      }}
    >
      <button
        type="button"
        className="flex min-w-0 items-center rounded-sm px-0.5 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        aria-expanded={!collapsed}
        aria-label={
          collapsed
            ? t('components.tab.bar.TabClusterChip.expand', 'Expand {{name}}', {
                name: cluster.name
              })
            : t('components.tab.bar.TabClusterChip.collapse', 'Collapse {{name}}', {
                name: cluster.name
              })
        }
        onClick={toggleCollapsed}
        onDoubleClick={(event) => {
          event.stopPropagation()
          startRename()
        }}
      >
        {body}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none hover:bg-accent/60 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring group-hover/cluster:opacity-100 data-[state=open]:opacity-100"
            aria-label={t('components.tab.bar.TabClusterChip.menu', 'Group options')}
          >
            <MoreHorizontal className="size-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-52"
          onCloseAutoFocus={(event) => {
            if (!renameAfterMenuCloseRef.current) {
              return
            }
            renameAfterMenuCloseRef.current = false
            event.preventDefault()
            requestAnimationFrame(() => inputRef.current?.focus())
          }}
        >
          <DropdownMenuItem
            onSelect={() => {
              renameAfterMenuCloseRef.current = true
              startRename()
            }}
          >
            <Pencil className="size-3.5" />
            {t('components.tab.bar.TabClusterChip.renameGroup', 'Rename group')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={toggleCollapsed}>
            {collapsed ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            {collapsed
              ? t('components.tab.bar.TabClusterChip.expandGroup', 'Expand group')
              : t('components.tab.bar.TabClusterChip.collapseGroup', 'Collapse group')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => moveCluster(-1)}>
            <ArrowLeft className="size-3.5" />
            {t('components.tab.bar.TabClusterChip.moveLeft', 'Move group left')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => moveCluster(1)}>
            <ArrowRight className="size-3.5" />
            {t('components.tab.bar.TabClusterChip.moveRight', 'Move group right')}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <span
                aria-hidden
                className="size-3 rounded-full"
                style={{ backgroundColor: cluster.color }}
              />
              {t('components.tab.bar.TabClusterChip.color', 'Group color')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-40">
              {TAB_COLOR_PALETTE.map((entry) =>
                entry.value === null ? null : (
                  <DropdownMenuItem
                    key={entry.value}
                    onSelect={() =>
                      useAppStore.getState().updateTabCluster(anchorTabId, { color: entry.value })
                    }
                  >
                    <span
                      aria-hidden
                      className="size-3 rounded-full"
                      style={{ backgroundColor: entry.value }}
                    />
                    {t(entry.labelKey, entry.label)}
                    {cluster.color === entry.value ? <Check className="ml-auto size-3.5" /> : null}
                  </DropdownMenuItem>
                )
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => useAppStore.getState().ungroupTabCluster(anchorTabId)}>
            <Ungroup className="size-3.5" />
            {t('components.tab.bar.TabClusterChip.ungroup', 'Ungroup')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              confirmBulkClose(
                'group',
                () => memberIds,
                () => useAppStore.getState().closeTabCluster(anchorTabId)
              )
            }
          >
            <X className="size-3.5" />
            {t('components.tab.bar.TabClusterChip.close', 'Close group')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

/** A collapsed run's only visible piece; keeps the anchor's slot id for overflow navigation. */
export function TabClusterChipSlot({
  anchorTabId,
  worktreeId,
  groupId,
  head
}: {
  anchorTabId: string
  worktreeId: string
  groupId: string
  head: TabClusterHead
}): React.JSX.Element {
  return (
    <div
      data-tab-strip-slot={anchorTabId}
      data-tab-cluster-slot={head.cluster.id}
      className="flex flex-none items-center px-0.5"
    >
      <TabClusterChip
        anchorTabId={anchorTabId}
        worktreeId={worktreeId}
        groupId={groupId}
        head={head}
        slot
      />
    </div>
  )
}
