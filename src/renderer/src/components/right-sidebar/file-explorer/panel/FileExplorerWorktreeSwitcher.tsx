import React, { useMemo, useState } from 'react'
import { Check, ChevronDown, FolderGit2, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  BROWSE_WORKTREE_SEARCH_FROM,
  explorerBrowseWorktreeSubtitleHint,
  type ExplorerBrowseWorktreeChoice
} from '../navigation/file-explorer-browse-worktree'

export type FileExplorerWorktreeSwitcherProps = {
  choices: readonly ExplorerBrowseWorktreeChoice[]
  /** The picked choice id; the bot's own worktree when nothing was switched. */
  value: string
  onPick: (id: string) => void
  disabled?: boolean
}

/** The explorer's worktree picker: which worktree the file tree roots at. */
export function FileExplorerWorktreeSwitcher({
  choices,
  value,
  onPick,
  disabled = false
}: FileExplorerWorktreeSwitcherProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const current = choices.find((choice) => choice.id === value)
  const currentLabel = current?.label ?? t('fileExplorer.worktree.home', 'Bot workspace')
  const triggerLabel = t(
    'fileExplorer.worktree.openPicker',
    'Workspace: {{name}}. Opens the worktree list.',
    { name: currentLabel }
  )
  const searchable = choices.length >= BROWSE_WORKTREE_SEARCH_FROM
  const query = filter.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      query
        ? choices.filter(
            (choice) =>
              choice.label.toLowerCase().includes(query) ||
              (choice.subtitle ?? '').toLowerCase().includes(query)
          )
        : choices,
    [choices, query]
  )
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setFilter('')
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted-disclosure"
              size="icon-xs"
              disabled={disabled || choices.length === 0}
              aria-label={triggerLabel}
              aria-haspopup="menu"
              aria-expanded={open}
              data-explorer-worktree-switcher=""
              className="relative shrink-0"
              onClick={(event) => event.stopPropagation()}
            >
              <FolderGit2 className="size-3" />
              <ChevronDown className="absolute bottom-0 right-0 size-2" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {triggerLabel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" sideOffset={4} className="w-80">
        <div className="max-h-80 overflow-y-auto scrollbar-sleek">
          {searchable ? (
            <div className="sticky top-0 z-10 bg-popover p-1">
              <div className="flex items-center gap-1 rounded-sm border border-input px-1.5 py-0.5">
                <Search className="size-3 shrink-0 text-muted-foreground" />
                <input
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder={t('fileExplorer.worktree.search', 'Search worktrees')}
                  className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                  aria-label={t('fileExplorer.worktree.search', 'Search worktrees')}
                />
              </div>
            </div>
          ) : null}
          {filtered.map((choice) => {
            const selected = choice.id === value
            const itemLabel = choice.home
              ? t('fileExplorer.worktree.home', 'Bot workspace')
              : choice.label
            return choice.sameHost ? (
              <DropdownMenuItem
                key={choice.id}
                disabled={disabled}
                onSelect={() => {
                  setOpen(false)
                  onPick(choice.id)
                }}
              >
                <Check className={cn('size-3 shrink-0', selected ? 'opacity-100' : 'opacity-0')} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{itemLabel}</span>
                  {choice.subtitle ? (
                    <span
                      className="truncate text-[11px] leading-4 text-muted-foreground"
                      title={choice.subtitle}
                    >
                      {explorerBrowseWorktreeSubtitleHint(choice.subtitle)}
                    </span>
                  ) : null}
                </span>
              </DropdownMenuItem>
            ) : (
              <Tooltip key={choice.id}>
                <TooltipTrigger asChild>
                  <DropdownMenuItem disabled>
                    <Check className="size-3 shrink-0 opacity-0" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{choice.label}</span>
                      {choice.subtitle ? (
                        <span
                          className="truncate text-[11px] leading-4 text-muted-foreground"
                          title={choice.subtitle}
                        >
                          {explorerBrowseWorktreeSubtitleHint(choice.subtitle)}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {t('fileExplorer.worktree.otherHost', 'Different host')}
                    </span>
                  </DropdownMenuItem>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={4}>
                  {t(
                    'fileExplorer.worktree.otherHostHint',
                    "On another host; this panel reads files through the bot's own host."
                  )}
                </TooltipContent>
              </Tooltip>
            )
          })}
          {filtered.length === 0 ? (
            <DropdownMenuItem disabled>
              {t('fileExplorer.worktree.noMatches', 'No matching worktrees')}
            </DropdownMenuItem>
          ) : null}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
