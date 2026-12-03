import { ChevronDown, GitBranch } from 'lucide-react'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import { capBotWorkspaceLines } from '../../../../shared/bots/bot-sidebar-workspaces'

export function BotSidebarWorkspaces({
  workspaces,
  activeLine,
  lineageChildrenByParentIdentity,
  hostId,
  lineNotes,
  expanded,
  onToggle,
  onFoldBot,
  onOpen
}: {
  workspaces: readonly Worktree[]
  activeLine?: Worktree
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  hostId: ExecutionHostId
  lineNotes?: ReadonlyMap<string, string>
  expanded: boolean
  onToggle: () => void
  onFoldBot?: () => void
  onOpen: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (workspaces.length === 0) {
    return null
  }
  const capped = capBotWorkspaceLines(workspaces, activeLine)
  const heading = (
    <>
      <GitBranch className="size-2.5 shrink-0" />
      <span className="truncate">
        {t('bots.workspaces.heading', 'Workspaces · {{total}}', { total: workspaces.length })}
      </span>
    </>
  )
  const headingClassName =
    'flex min-w-0 items-center gap-1 self-start pt-0.5 pb-px pl-1 text-2xs text-muted-foreground'
  return (
    <>
      {onFoldBot ? (
        <button
          type="button"
          className={`${headingClassName} cursor-pointer rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50`}
          aria-expanded
          onClick={onFoldBot}
        >
          {heading}
          <ChevronDown className="size-2.5 shrink-0" />
        </button>
      ) : (
        <div className={headingClassName}>{heading}</div>
      )}
      <AttachedWorktreeCards
        roots={expanded ? workspaces : capped.visible}
        lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
        compactLine
        lineOwnerHostId={hostId}
        lineNotes={lineNotes}
        onOpen={onOpen}
      />
      {capped.hiddenCount > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-1 self-start"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <span className="text-muted-foreground">
            {expanded
              ? t('bots.workspaces.showFewer', 'Show fewer')
              : t('bots.workspaces.showMore', 'Show {{count}} more', {
                  count: capped.hiddenCount
                })}
          </span>
        </Button>
      ) : null}
    </>
  )
}
