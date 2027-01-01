import { useState } from 'react'
import { createPortal } from 'react-dom'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ShellIcon } from '@/components/terminal/shells/ShellIcon'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { usePaneHeaderTabSources, usePaneHeaderTitle } from './use-pane-header-title'
import { focusPaneAfterActivation } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { parkedPaneTitleSlots } from '@/components/terminal/workspace-mounting/terminal-pane-title-slots'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { basename } from '@/lib/path'

type PaneListProps = {
  tabId: string
  worktreeId: string
  executionHostId?: string
  onActivate: (tabId: string, leafId: string) => void
  dismiss: () => void
}

export function TerminalTabPaneList({
  tabId,
  worktreeId,
  executionHostId,
  onActivate,
  dismiss
}: PaneListProps) {
  const [hoveredLeaf, setHoveredLeaf] = useState<string | null>(null)
  const [focusedLeaf, setFocusedLeaf] = useState<string | null>(null)
  const preview = hoveredLeaf ?? focusedLeaf
  const layout = useAppStoreEntry('terminalLayoutsByTabId', tabId)
  const folderPath = useWorktreeById(worktreeId)?.path ?? ''
  const tabSources = usePaneHeaderTabSources(tabId, worktreeId)
  if (layout?.root?.type !== 'split') {
    return null
  }
  const manager = findRegisteredTerminalTab(tabId, worktreeId)?.tab.getManager()
  const previewPane = preview && manager?.getPanes().find((pane) => pane.leafId === preview)
  const slots = manager ? null : parkedPaneTitleSlots(tabId, worktreeId, layout.ptyIdsByLeafId)
  const leaves = collectLeafIds(layout.root)
  const current = manager?.getActivePane()?.leafId ?? layout.activeLeafId ?? leaves[0]
  return (
    <div className="-mx-1.5 -mb-1.5 max-h-[min(50vh,20rem,calc(var(--radix-tooltip-content-available-height)-7rem))] overflow-y-auto overscroll-contain border-t border-border pt-1.5 scrollbar-sleek">
      {previewPane &&
        preview !== current &&
        createPortal(<div aria-hidden className="pane-preview-rim" />, previewPane.container)}
      {leaves.map((leafId, index) =>
        leafId === current ? null : (
          <PaneRow
            key={leafId}
            onHoverLeaf={setHoveredLeaf}
            onFocusLeaf={setFocusedLeaf}
            executionHostId={executionHostId}
            titleInputs={{
              tabId,
              leafId,
              paneId: manager?.getNumericIdForLeaf(leafId) ?? slots?.get(leafId) ?? -(index + 1),
              folderPath,
              userTitle: layout.titlesByLeafId?.[leafId],
              tabSources
            }}
            onSelect={() => {
              dismiss()
              // Scrollback hydration reads the saved layout before a manager can accept focus events.
              if (!findRegisteredTerminalTab(tabId, worktreeId)?.tab.getManager()) {
                const saved = useAppStore.getState().terminalLayoutsByTabId[tabId]
                if (!saved || !collectLeafIds(saved.root).includes(leafId)) {
                  return
                }
                appStoreActions.setTabLayout(tabId, {
                  ...saved,
                  activeLeafId: leafId,
                  expandedLeafId: saved.expandedLeafId ? leafId : null
                })
              }
              onActivate(tabId, leafId)
              focusPaneAfterActivation(tabId, leafId, {
                followExpansion: true,
                flashFocusedPane: true
              })
            }}
          />
        )
      )}
    </div>
  )
}

function PaneRow({
  titleInputs,
  onHoverLeaf,
  onFocusLeaf,
  executionHostId,
  onSelect
}: {
  onHoverLeaf: (leafId: string | null) => void
  onFocusLeaf: (leafId: string | null) => void
  titleInputs: Parameters<typeof usePaneHeaderTitle>[0]
  executionHostId?: string
  onSelect: () => void
}) {
  const t = useTranslate()
  const { title, source, subLabel, agentType } = usePaneHeaderTitle(titleInputs)
  const shell = titleInputs.tabSources.shell
  const program = agentType
    ? getAgentLabel(agentType)
    : shell
      ? basename(shell)
      : t('tabHoverCard.terminal', 'Terminal')
  const folder = basename(titleInputs.folderPath)
  const description = source === 'agent' && folder ? folder : title
  const context = agentType ? folder : subLabel
  const detail =
    context && context !== program && context !== description ? `${program} · ${context}` : program
  return (
    <HoverCard openDelay={400} closeDelay={0}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          data-tab-pane-id={titleInputs.leafId}
          className="flex w-full items-center gap-2 rounded-sm px-1.5 py-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
          onPointerEnter={() => onHoverLeaf(titleInputs.leafId)}
          onPointerLeave={() => onHoverLeaf(null)}
          onPointerCancel={() => onHoverLeaf(null)}
          onFocus={() => onFocusLeaf(titleInputs.leafId)}
          onBlur={() => onFocusLeaf(null)}
          onClick={onSelect}
        >
          <span
            aria-hidden
            className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground"
          >
            {agentType ? (
              <AgentIcon agent={agentType} size={14} executionHostId={executionHostId} />
            ) : (
              <ShellIcon shell={shell} />
            )}
          </span>
          <span className="truncate leading-4" dir="auto">
            {description}
          </span>
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        role="tooltip"
        side="right"
        sideOffset={12}
        variant="row-details"
        className="pointer-events-none z-[100]"
      >
        <div dir="auto" className="font-medium">
          {description}
        </div>
        <div className="mt-1 text-muted-foreground">{detail}</div>
      </HoverCardContent>
    </HoverCard>
  )
}
