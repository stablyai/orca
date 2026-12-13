import React from 'react'
import { SquareTerminal } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useLiveTerminalTabTitle } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import WorktreeContextMenu from '../../workspace-actions/context-menu/WorktreeContextMenu'
import { resolveTerminalTabTitle } from '../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'

/** Hide Git details flattens the sidebar to project -> terminals: a git worktree draws its terminals, not a card. */
export function shouldFlattenWorktreeRow(
  settings: { hideGitDetails?: boolean } | null | undefined,
  worktree: Pick<Worktree, 'id'>
): boolean {
  return settings?.hideGitDetails === true && !worktree.id.startsWith('folder:')
}

type FlatTerminalsRowProps = {
  worktree: Worktree
  isActiveWorktree: boolean
  isMultiSelected: boolean
  contentIndent: number
  selectedWorktrees?: readonly Worktree[]
  onContextMenuSelect: (event: React.MouseEvent<HTMLElement>) => readonly Worktree[]
  onImmediateActivate: (worktreeId: string, rowKey: string | undefined) => void
  rowKey: string
}

function TerminalLine({
  tab,
  worktree,
  selected,
  generatedTitlesEnabled,
  onActivate
}: {
  tab: TerminalTab
  worktree: Worktree
  selected: boolean
  generatedTitlesEnabled: boolean
  onActivate: (tabId: string) => void
}): React.JSX.Element {
  const liveTitle = useLiveTerminalTabTitle(tab.id, tab.title)
  const title = resolveTerminalTabTitle(
    { ...tab, title: liveTitle },
    generatedTitlesEnabled,
    tab.title
  )
  return (
    <button
      type="button"
      data-flat-terminal-tab-id={tab.id}
      data-worktree-id={worktree.id}
      onClick={(event) => {
        event.stopPropagation()
        onActivate(tab.id)
      }}
      className={cn(
        'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-sm',
        'hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'bg-accent text-accent-foreground' : 'text-foreground/90'
      )}
    >
      <SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
    </button>
  )
}

export function FlatTerminalsRow({
  worktree,
  isActiveWorktree,
  isMultiSelected,
  contentIndent,
  selectedWorktrees,
  onContextMenuSelect,
  onImmediateActivate,
  rowKey
}: FlatTerminalsRowProps): React.JSX.Element {
  const t = useTranslate()
  const tabs = useAppStore((s) => s.tabsByWorktree[worktree.id])
  const activeTabId = useAppStore((s) => s.activeTabIdByWorktree[worktree.id])
  const generatedTitlesEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  const activate = (tabId: string | null): void => {
    onImmediateActivate(worktree.id, rowKey)
    if (activateAndRevealWorkspace(worktree.id, { executionHostId: worktree.hostId }) === false) {
      return
    }
    if (tabId) {
      activateTabAndFocusPane(tabId, null)
      activateTerminalTabOnOwner(worktree.id, tabId, null)
    }
  }
  return (
    <WorktreeContextMenu
      worktree={worktree}
      selectedWorktrees={isMultiSelected ? selectedWorktrees : undefined}
      onContextMenuSelect={onContextMenuSelect}
    >
      <div
        data-flat-terminals-row=""
        className="flex flex-col gap-0.5 py-0.5"
        style={{ paddingLeft: contentIndent > 0 ? `${contentIndent}px` : undefined }}
      >
        {tabs && tabs.length > 0 ? (
          tabs.map((tab) => (
            <TerminalLine
              key={tab.id}
              tab={tab}
              worktree={worktree}
              selected={isActiveWorktree && tab.id === activeTabId}
              generatedTitlesEnabled={generatedTitlesEnabled}
              onActivate={activate}
            />
          ))
        ) : (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              activate(null)
            }}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-muted-foreground',
              'hover:bg-accent/50',
              isActiveWorktree && 'bg-accent text-accent-foreground'
            )}
          >
            <SquareTerminal className="size-3.5 shrink-0" />
            {t('workspace.card.noTerminals', 'No terminals')}
          </button>
        )}
      </div>
    </WorktreeContextMenu>
  )
}
