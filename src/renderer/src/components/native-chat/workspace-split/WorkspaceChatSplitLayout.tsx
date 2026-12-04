import { useCallback, type CSSProperties } from 'react'
import { Columns2, Rows2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { cn } from '@/lib/class-names'
import { registerTabGroupBody } from '@/components/tab-group/retained-pane/tab-group-body-geometry'
import { tabGroupBodyAnchorName } from '@/components/tab-group/retained-pane/tab-group-body-anchor'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type { ShownNativeChatSurfaceEntry } from '../pane/routing/native-chat-surface-slots'
import { useWorkspaceChatSplitStore, type WorkspaceChatSplit } from './workspace-chat-split'
import { focusWorkspaceChatSplitPane } from './workspace-chat-split-actions'

function WorkspaceChatSplitPane({ entry }: { entry: ShownNativeChatSurfaceEntry }) {
  const t = useTranslate()
  const workspaceName = useAppStore((state) => {
    const workspace = state.getKnownWorktreeById(
      entry.worktreeId,
      parseExecutionHostId(entry.owner)?.id
    )
    const project = workspace
      ? getIndexedReposById(state.repos, workspace.repoId).find(
          (repo) => getRepoExecutionHostId(repo) === entry.owner
        )
      : undefined
    return [project?.displayName, workspace?.displayName || workspace?.branch]
      .filter(Boolean)
      .join(' · ')
  })
  const hostName = useAppStore((state) => {
    const host = parseExecutionHostId(entry.owner)
    return host ? selectExecutionHostDisplayLabel(state, host.id, { t }) : ''
  })
  const anchorId = entry.anchorGroupId!
  const setBodyRef = useCallback(
    (node: HTMLDivElement | null) => (node ? registerTabGroupBody(anchorId, node) : undefined),
    [anchorId]
  )
  const bodyStyle: CSSProperties & { anchorName: string } = {
    anchorName: tabGroupBodyAnchorName(anchorId)
  }
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <div className={cn('shrink-0 border-b p-1', entry.isFocusedGroup && 'bg-accent')}>
        <Button
          variant="ghost"
          size="sm"
          className="h-auto w-full min-w-0 text-left"
          onClick={() => focusWorkspaceChatSplitPane(entry)}
          aria-pressed={entry.isFocusedGroup}
        >
          <span className="flex w-full min-w-0 flex-col gap-0.5">
            <span className="flex w-full min-w-0 items-center gap-2 text-xs">
              <span className="truncate">{workspaceName}</span>
              <span className="ml-auto truncate text-muted-foreground">{hostName}</span>
            </span>
            <span className="w-full truncate text-xs text-muted-foreground">
              {entry.tab.customLabel || entry.tab.generatedLabel || entry.tab.label}
            </span>
          </span>
        </Button>
      </div>
      <div ref={setBodyRef} className="min-h-0 flex-1" style={bodyStyle} />
    </section>
  )
}

export function WorkspaceChatSplitLayout({
  split,
  entries
}: {
  split: WorkspaceChatSplit
  entries: readonly ShownNativeChatSurfaceEntry[]
}): React.JSX.Element {
  const t = useTranslate()
  const actions = [
    {
      label: t('workspaceChatSplit.sideBySide', 'Show chats side by side'),
      icon: Columns2,
      direction: 'horizontal' as const
    },
    {
      label: t('workspaceChatSplit.stacked', 'Stack chats vertically'),
      icon: Rows2,
      direction: 'vertical' as const
    }
  ]
  const closeLabel = t('workspaceChatSplit.close', 'Close split view')
  return (
    <div
      className="absolute inset-0 flex min-h-0 flex-col"
      data-workspace-chat-split={split.direction}
    >
      <div className="flex shrink-0 items-center justify-end gap-1 border-b bg-background px-2 py-1 text-foreground">
        {actions.map(({ label, icon: Icon, direction }) => (
          <Tooltip key={direction}>
            <TooltipTrigger asChild>
              <Button
                variant={split.direction === direction ? 'secondary' : 'ghost'}
                size="icon-xs"
                aria-label={label}
                aria-pressed={split.direction === direction}
                onClick={() =>
                  useWorkspaceChatSplitStore.setState({ split: { ...split, direction } })
                }
              >
                <Icon />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {label}
            </TooltipContent>
          </Tooltip>
        ))}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={closeLabel}
              onClick={() => useWorkspaceChatSplitStore.setState({ split: null })}
            >
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <div
        className={cn(
          'flex min-h-0 flex-1 gap-px bg-border',
          split.direction === 'vertical' && 'flex-col'
        )}
      >
        {entries.map((entry) => (
          <WorkspaceChatSplitPane key={entry.anchorGroupId} entry={entry} />
        ))}
      </div>
    </div>
  )
}
