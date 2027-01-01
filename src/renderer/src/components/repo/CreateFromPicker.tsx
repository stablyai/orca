import React from 'react'
import { defaultFilter } from 'cmdk'
import { Check, ChevronsUpDown, GitBranch, RotateCw, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import {
  branchRefLabel,
  branchRefLabels,
  probedDefaultBranchRef
} from '#shared/git/refs/branch-ref-label'
import type { Repo } from '#shared/repository/repo-types'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import type { Worktree } from '#shared/worktree/types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { useCreateFromPickerRefs } from './create-from-picker-refs'
import { useTranslate } from '@/i18n/use-translate'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'

const DEFAULT_VALUE = '__project_default__'

function filterBranch(value: string, search: string, keywords?: string[]): number {
  const trimmedSearch = search.trim()
  return trimmedSearch ? defaultFilter(value, trimmedSearch, keywords) : 1
}

export function createBranchOptions(
  effectiveDefault: string | null,
  searchResults: readonly string[],
  worktrees: readonly Worktree[]
) {
  const options = new Set<string>()
  if (effectiveDefault) {
    options.add(effectiveDefault)
  }
  for (const worktree of worktrees) {
    const branch = worktree.branch.trim().replace(/^refs\/heads\//, '')
    if (branch) {
      options.add(searchResults.includes(branch) ? branch : `refs/heads/${branch}`)
    }
  }
  for (const branch of searchResults) {
    options.add(branch)
  }
  const merged = Array.from(options)
  const labels = branchRefLabels(merged)
  merged.sort((left, right) =>
    compareDisplayName(labels.get(left) ?? left, labels.get(right) ?? right)
  )
  return { options: merged, labels }
}

function cancelFocusFrame(frame: { current: number | null }): void {
  if (frame.current !== null) {
    cancelAnimationFrame(frame.current)
    frame.current = null
  }
}

export function CreateFromPicker({
  repoId,
  repoMap,
  worktrees,
  value,
  triggerClassName,
  compact = false,
  row = false,
  readOnly = false,
  onValueChange,
  onSetDefault,
  focusAfterPickRef
}: {
  repoId: string
  repoMap: Map<string, Repo>
  worktrees: Worktree[]
  value: string
  triggerClassName?: string
  compact?: boolean
  /** The value of one of the start page's option rows, drawn as the pickers in the other rows. */
  row?: boolean
  readOnly?: boolean
  onValueChange: (baseBranch: string) => void
  onSetDefault?: (baseBranch: string) => void | Promise<void>
  /** Takes the keyboard once a branch is picked, instead of the trigger. */
  focusAfterPickRef?: React.RefObject<HTMLElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const repo = repoMap.get(repoId)
  const repoHostId = repo ? getRepoExecutionHostId(repo) : undefined
  const [open, setOpen] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const focusFrameRef = React.useRef<number | null>(null)
  const [query, setQuery] = React.useState('')
  const {
    defaultBaseRef,
    searchResults,
    isSearching,
    searchFailed,
    refusedWslDistro,
    retryStartingWslDistro
  } = useCreateFromPickerRefs({ repoHostId, repoId, open, query })
  const listId = React.useId()
  const effectiveDefault =
    repo?.worktreeBaseRef ?? probedDefaultBranchRef(defaultBaseRef, searchResults)
  const selectedValue = value || DEFAULT_VALUE
  const projectDefaultLabel = t(
    'auto.components.automations.CreateFromPicker.ef6d762538',
    'Project default'
  )
  const defaultBranchLabel = effectiveDefault
    ? t('auto.components.automations.CreateFromPicker.e53d306056', '{{value0}} (default)', {
        value0: branchRefLabel(effectiveDefault)
      })
    : projectDefaultLabel
  const selectedLabel = (value ? branchRefLabel(value) : null) || defaultBranchLabel
  const compactLabel = value
    ? branchRefLabel(value)
    : effectiveDefault
      ? branchRefLabel(effectiveDefault)
      : projectDefaultLabel
  const { options: branchOptions, labels } = React.useMemo(
    () => createBranchOptions(effectiveDefault, searchResults, worktrees),
    [effectiveDefault, searchResults, worktrees]
  )

  function renderBranchContextMenu(branch: string, row: React.ReactNode): React.ReactNode {
    if (!onSetDefault || !branch) {
      return row
    }
    const isDefault = effectiveDefault === branch
    return (
      <ContextMenu key={branch}>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent className="z-[70]">
          <ContextMenuItem
            disabled={isDefault}
            onSelect={() => {
              void onSetDefault(branch)
            }}
          >
            <Star className="size-3.5" />
            {isDefault
              ? t('auto.components.agent.AgentCombobox.1b0d6965fa', 'Current default')
              : t('auto.components.agent.AgentCombobox.9c6b59fe58', 'Set as default')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  const setInputNode = React.useCallback(
    (node: HTMLInputElement | null): void => {
      if (node === null) {
        cancelFocusFrame(focusFrameRef)
      }
      inputRef.current = node
    },
    [focusFrameRef, inputRef]
  )

  const focusSearchInput = React.useCallback(() => {
    cancelFocusFrame(focusFrameRef)
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      inputRef.current?.focus()
    })
  }, [focusFrameRef, inputRef])

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (!nextOpen) {
        cancelFocusFrame(focusFrameRef)
        setQuery('')
      }
    },
    [focusFrameRef, setOpen, setQuery]
  )

  const pick = (baseBranch: string): void => {
    onValueChange(baseBranch)
    setOpen(false)
    setQuery('')
    // Not once it has closed: the search field would swallow what is typed during the animation.
    focusAfterPickRef?.current?.focus()
  }

  const compactTriggerContent = (
    <>
      <GitBranch className="size-3 shrink-0" aria-hidden="true" />
      <FilePathCursorTooltip path={compactLabel}>
        <span className="min-w-0 truncate font-mono">{compactLabel}</span>
      </FilePathCursorTooltip>
      {!readOnly ? <ChevronsUpDown className="size-3 shrink-0 opacity-60" /> : null}
    </>
  )
  const trigger = row ? (
    <button
      type="button"
      role="combobox"
      disabled={readOnly}
      aria-expanded={open}
      aria-controls={listId}
      aria-label={`${t('auto.components.automations.CreateFromPicker.dd3841b442', 'Branch from')}: ${compactLabel}`}
      className={cn(
        '-ml-2 flex h-7 w-[calc(100%+0.5rem)] min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md border border-transparent bg-transparent px-2 text-left text-[12.5px] font-normal outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:pointer-events-none disabled:opacity-50',
        value ? 'text-foreground' : 'text-muted-foreground'
      )}
    >
      <FilePathCursorTooltip path={compactLabel}>
        <span className="min-w-0 truncate">{compactLabel}</span>
      </FilePathCursorTooltip>
      <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
    </button>
  ) : compact ? (
    readOnly ? (
      <span
        aria-label={`${t('auto.components.automations.CreateFromPicker.dd3841b442', 'Branch from')}: ${compactLabel}`}
        className={cn(
          'inline-flex h-6 max-w-44 items-center gap-1 rounded-md border border-border bg-muted/30 px-1.5 text-[11px] text-muted-foreground opacity-70',
          triggerClassName
        )}
      >
        {compactTriggerContent}
      </span>
    ) : (
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={t('auto.components.automations.CreateFromPicker.dd3841b442', 'Branch from')}
        className={cn(
          'inline-flex h-6 max-w-44 items-center gap-1 rounded-md border border-border bg-muted/30 px-1.5 text-[11px] text-muted-foreground',
          'cursor-pointer hover:bg-accent hover:text-foreground',
          'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
          triggerClassName
        )}
      >
        {compactTriggerContent}
      </button>
    )
  ) : (
    <Button
      type="button"
      variant="outline"
      role="combobox"
      aria-expanded={open}
      className={cn('h-9 w-full justify-between px-3 text-sm font-normal', triggerClassName)}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 text-muted-foreground">
          {t('auto.components.automations.CreateFromPicker.dd3841b442', 'Branch from')}
        </span>
        <span className="truncate">{selectedLabel}</span>
      </span>
      <ChevronsUpDown className="size-4 opacity-50" />
    </Button>
  )

  return (
    <div className="space-y-2">
      {readOnly ? (
        trigger
      ) : (
        <Popover open={open} onOpenChange={handleOpenChange}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-[var(--radix-popover-trigger-width)] min-w-[18rem] p-0"
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              focusSearchInput()
            }}
            onCloseAutoFocus={(event) => {
              const next = focusAfterPickRef?.current
              if (next && next === document.activeElement) {
                event.preventDefault()
              }
            }}
          >
            <Command filter={filterBranch}>
              <CommandInput
                ref={setInputNode}
                value={query}
                onValueChange={setQuery}
                placeholder={t(
                  'auto.components.automations.CreateFromPicker.f061f49e3f',
                  'Search repo branches...'
                )}
              />
              <CommandList id={listId} className="max-h-72">
                {refusedWslDistro ? (
                  <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-1.5 text-xs text-muted-foreground">
                    <span className="min-w-0 break-words">
                      {refusedWslDistro.state === 'stopped'
                        ? t(
                            'repoBaseRefPicker.wslDistroStopped',
                            "WSL distro '{{distro}}' is not running.",
                            { distro: refusedWslDistro.distro }
                          )
                        : t(
                            'auto.components.sidebar.RepoScanUnavailableIndicator.wslUnverifiableTitle',
                            "Couldn't confirm WSL distro {{value0}} is running",
                            { value0: refusedWslDistro.distro }
                          )}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="shrink-0"
                      onClick={retryStartingWslDistro}
                    >
                      <RotateCw className="size-3" />
                      {refusedWslDistro.state === 'stopped'
                        ? t('repoBaseRefPicker.startAndRetry', 'Start and retry')
                        : t('common.retry', 'Retry')}
                    </Button>
                  </div>
                ) : searchFailed ? (
                  <div
                    role="alert"
                    className="border-b border-border px-2 py-1.5 text-xs text-destructive last:border-b-0"
                  >
                    {t(
                      'auto.components.right.sidebar.CreatePullRequest.branchDiscoveryFailed',
                      'Branch discovery failed.'
                    )}
                  </div>
                ) : null}
                {searchFailed ? null : (
                  <CommandEmpty>
                    {isSearching
                      ? t(
                          'auto.components.automations.CreateFromPicker.9ce96621f4',
                          'Searching branches...'
                        )
                      : t(
                          'auto.components.automations.CreateFromPicker.79512f22a7',
                          'No branches found.'
                        )}
                  </CommandEmpty>
                )}
                {renderBranchContextMenu(
                  effectiveDefault ?? '',
                  <CommandItem
                    value={effectiveDefault ? `${effectiveDefault} default` : 'project default'}
                    onSelect={() => pick('')}
                  >
                    <Check
                      className={cn(
                        'size-4',
                        selectedValue === DEFAULT_VALUE ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                    <FilePathCursorTooltip path={effectiveDefault ?? projectDefaultLabel}>
                      <span className="min-w-0 truncate">{defaultBranchLabel}</span>
                    </FilePathCursorTooltip>
                  </CommandItem>
                )}
                {branchOptions
                  .filter((branch) => !(effectiveDefault === branch))
                  .map((branch) =>
                    renderBranchContextMenu(
                      branch,
                      <CommandItem key={branch} value={branch} onSelect={() => pick(branch)}>
                        <Check
                          className={cn('size-4', value === branch ? 'opacity-100' : 'opacity-0')}
                        />
                        <FilePathCursorTooltip path={branch}>
                          <span className="min-w-0 truncate">{labels.get(branch)}</span>
                        </FilePathCursorTooltip>
                      </CommandItem>
                    )
                  )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
