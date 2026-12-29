import React from 'react'
import { Check, ChevronsUpDown, GitBranch, RotateCw } from 'lucide-react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  branchRefLabel,
  branchRefLabels,
  probedDefaultBranchRef
} from '#shared/git/refs/branch-ref-label'
import type { ProjectMember } from '#shared/project/project-types'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useMemberBaseRefPickerRefs, type RefusedWslDistro } from './member-base-ref-picker-refs'

type MemberBaseRefPickerProps = {
  projectId: string
  member: ProjectMember
  executionHostId?: ExecutionHostId | null
  isAnchor?: boolean
  isVm?: boolean
  value: string
  disabled?: boolean
  onValueChange: (value: string) => void
}

function configuredDefaultForMember(
  member: ProjectMember,
  linkedRepoWorktreeBaseRef?: string | null
): string | null {
  const baseBranch = member.defaultBaseBranch || linkedRepoWorktreeBaseRef
  if (baseBranch) {
    return member.defaultRemote && !baseBranch.includes('/')
      ? `${member.defaultRemote}/${baseBranch}`
      : baseBranch
  }
  return member.defaultRemote ? `${member.defaultRemote}/HEAD` : null
}

function buildBranchOptions(
  effectiveDefault: string | null,
  searchRefs: readonly string[],
  selectedValue: string
) {
  const options = new Set<string>()
  if (effectiveDefault) {
    options.add(effectiveDefault)
  }
  if (selectedValue) {
    options.add(selectedValue)
  }
  for (const ref of searchRefs) {
    options.add(ref)
  }
  const merged = Array.from(options)
  const labels = branchRefLabels(merged)
  merged.sort((left, right) => (labels.get(left) ?? left).localeCompare(labels.get(right) ?? right))
  return { options: merged, labels }
}

function isSameAsDefault(
  branch: string,
  effectiveDefault: string | null,
  labels: ReadonlyMap<string, string>
): boolean {
  if (!effectiveDefault) {
    return false
  }
  if (branch === effectiveDefault) {
    return true
  }
  return !effectiveDefault.startsWith('refs/') && labels.get(branch) === effectiveDefault
}

function cancelFocusFrame(frame: { current: number | null }): void {
  if (frame.current !== null) {
    cancelAnimationFrame(frame.current)
    frame.current = null
  }
}

function WslDistroRefusalBanner({
  refusedWslDistro,
  onRetry
}: {
  refusedWslDistro: RefusedWslDistro
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 break-words">
        {refusedWslDistro.state === 'stopped'
          ? t('repoBaseRefPicker.wslDistroStopped', "WSL distro '{{distro}}' is not running.", {
              distro: refusedWslDistro.distro
            })
          : t(
              'auto.components.sidebar.RepoScanUnavailableIndicator.wslUnverifiableTitle',
              "Couldn't confirm WSL distro {{value0}} is running",
              { value0: refusedWslDistro.distro }
            )}
      </span>
      <Button type="button" variant="ghost" size="xs" className="shrink-0" onClick={onRetry}>
        <RotateCw className="size-3" />
        {refusedWslDistro.state === 'stopped'
          ? t('repoBaseRefPicker.startAndRetry', 'Start and retry')
          : t('common.retry', 'Retry')}
      </Button>
    </div>
  )
}

function MemberBaseRefPickerOptions({
  effectiveDefault,
  visibleBranchOptions,
  labels,
  value,
  trimmedQuery,
  queryMatchesOption,
  onSelect
}: {
  effectiveDefault: string | null
  visibleBranchOptions: readonly string[]
  labels: ReadonlyMap<string, string>
  value: string
  trimmedQuery: string
  queryMatchesOption: boolean
  onSelect: (branch: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const projectDefaultLabel = t(
    'auto.components.automations.CreateFromPicker.ef6d762538',
    'Project default'
  )
  const defaultOptionLabel = effectiveDefault
    ? t('auto.components.automations.CreateFromPicker.e53d306056', '{{value0}} (default)', {
        value0: branchRefLabel(effectiveDefault)
      })
    : projectDefaultLabel

  return (
    <>
      <CommandItem
        value={effectiveDefault ? `${effectiveDefault} default` : 'project default'}
        onSelect={() => onSelect('')}
      >
        <Check className={cn('size-4', !value ? 'opacity-100' : 'opacity-0')} />
        <FilePathCursorTooltip path={effectiveDefault ?? projectDefaultLabel}>
          <span className="min-w-0 truncate">{defaultOptionLabel}</span>
        </FilePathCursorTooltip>
      </CommandItem>
      {visibleBranchOptions.map((branch) => (
        <CommandItem key={branch} value={branch} onSelect={() => onSelect(branch)}>
          <Check className={cn('size-4', value === branch ? 'opacity-100' : 'opacity-0')} />
          <FilePathCursorTooltip path={branch}>
            <span className="min-w-0 truncate">{labels.get(branch) ?? branch}</span>
          </FilePathCursorTooltip>
        </CommandItem>
      ))}
      {trimmedQuery && !queryMatchesOption ? (
        <CommandItem value={trimmedQuery} onSelect={() => onSelect(trimmedQuery)}>
          <Check className={cn('size-4', value === trimmedQuery ? 'opacity-100' : 'opacity-0')} />
          <span className="min-w-0 truncate font-mono">
            {t('newWorkspace.memberBaseBranches.useBranch', 'Use "{{branch}}"', {
              branch: trimmedQuery
            })}
          </span>
        </CommandItem>
      ) : null}
    </>
  )
}

export function MemberBaseRefPicker({
  projectId,
  member,
  executionHostId,
  isAnchor = false,
  isVm = false,
  value,
  disabled = false,
  onValueChange
}: MemberBaseRefPickerProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const focusFrameRef = React.useRef<number | null>(null)
  const listId = React.useId()
  const configuredDefault = configuredDefaultForMember(member)

  const {
    matchedRepo,
    matchedByRepoId,
    canQueryBranches,
    defaultBaseRef,
    searchResults,
    isSearching,
    refusedWslDistro,
    fallbackToInput,
    retryStartingWslDistro
  } = useMemberBaseRefPickerRefs({
    projectId,
    member,
    executionHostId,
    isAnchor,
    isVm,
    disabled,
    open,
    query,
    hasConfiguredDefault: Boolean(configuredDefault)
  })
  // Companion creation inherits linkedRepo.worktreeBaseRef for repo-linked members, not path-only matches.
  const memberDefault = configuredDefaultForMember(
    member,
    matchedByRepoId ? matchedRepo?.worktreeBaseRef : null
  )

  const setInputNode = React.useCallback((node: HTMLInputElement | null): void => {
    if (node === null) {
      cancelFocusFrame(focusFrameRef)
    }
    inputRef.current = node
  }, [])

  const focusSearchInput = React.useCallback(() => {
    cancelFocusFrame(focusFrameRef)
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      inputRef.current?.focus()
    })
  }, [])

  const ariaLabel = t(
    'newWorkspace.memberBaseBranches.memberInputAria',
    'Base branch for {{name}}',
    {
      name: member.displayName
    }
  )
  const defaultPlaceholder = t('settings.project.members.defaultBasePlaceholder', 'Default')

  if (!canQueryBranches || fallbackToInput) {
    return (
      <Input
        type="text"
        density="compact"
        variant="code"
        disabled={disabled}
        spellCheck={false}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        placeholder={memberDefault ?? defaultPlaceholder}
        className="w-2/5 max-w-48"
        aria-label={ariaLabel}
      />
    )
  }

  const searchRefs = searchResults.map((result) => result.refName)
  // Companion members with no configured/linked base start from HEAD, so only anchor repos use the repo probe as default.
  const effectiveDefault =
    memberDefault ??
    (isAnchor
      ? (matchedRepo?.worktreeBaseRef ?? probedDefaultBranchRef(defaultBaseRef, searchRefs))
      : null)
  const triggerLabel = value
    ? branchRefLabel(value)
    : effectiveDefault
      ? branchRefLabel(effectiveDefault)
      : defaultPlaceholder
  const { options: branchOptions, labels } = buildBranchOptions(effectiveDefault, searchRefs, value)
  // Preserve explicit overrides equal to the default so the active override stays checked and selectable.
  const visibleBranchOptions = branchOptions.filter(
    (branch) => value === branch || !isSameAsDefault(branch, effectiveDefault, labels)
  )
  const trimmedQuery = query.trim()
  const queryMatchesOption =
    !trimmedQuery ||
    visibleBranchOptions.some(
      (branch) => branch === trimmedQuery || labels.get(branch) === trimmedQuery
    )

  return (
    <Popover
      open={!disabled && open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen)
        if (!nextOpen) {
          cancelFocusFrame(focusFrameRef)
          setQuery('')
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          disabled={disabled}
          aria-expanded={!disabled && open}
          aria-controls={listId}
          aria-label={ariaLabel}
          className={cn(
            'inline-flex h-7 w-2/5 max-w-48 shrink-0 items-center justify-between gap-1.5 rounded-md border border-border bg-muted/30 px-2 text-xs text-foreground',
            'cursor-pointer hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            'disabled:cursor-not-allowed disabled:opacity-50',
            !value && 'text-muted-foreground'
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <GitBranch className="size-3 shrink-0 opacity-70" aria-hidden="true" />
            <FilePathCursorTooltip path={value || effectiveDefault || defaultPlaceholder}>
              <span className="min-w-0 truncate font-mono">{triggerLabel}</span>
            </FilePathCursorTooltip>
          </span>
          <ChevronsUpDown className="size-3 shrink-0 opacity-60" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        tone="panel"
        className="w-64"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusSearchInput()
        }}
      >
        <Command>
          <CommandInput
            ref={setInputNode}
            value={query}
            onValueChange={setQuery}
            placeholder={t(
              'auto.components.automations.CreateFromPicker.f061f49e3f',
              'Search repo branches...'
            )}
          />
          <CommandList id={listId} className="max-h-60">
            {refusedWslDistro ? (
              <WslDistroRefusalBanner
                refusedWslDistro={refusedWslDistro}
                onRetry={retryStartingWslDistro}
              />
            ) : null}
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
            <MemberBaseRefPickerOptions
              effectiveDefault={effectiveDefault}
              visibleBranchOptions={visibleBranchOptions}
              labels={labels}
              value={value}
              trimmedQuery={trimmedQuery}
              queryMatchesOption={queryMatchesOption}
              onSelect={(branch) => {
                onValueChange(branch)
                setOpen(false)
              }}
            />
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
