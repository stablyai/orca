import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { isRepoSearchQueryTooLarge, searchRepos } from '@/lib/workspace/catalog/repo-search'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { projectHostCountLabel } from '../../host-picker/project-host-count-label'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { TaskProjectPickerGroup } from '../../../../../shared/work-items/task-repo-selection'
import {
  getSelectedTaskRepoOrganization,
  getTaskRepoOrganizations,
  type TaskRepoOrganization
} from '#shared/work-items/task-repo-organizations'
import {
  searchTaskOrganizations,
  TaskProjectOrganizationSection
} from './task-project-organization-section'
import {
  getSelectedTaskProjectSource,
  hasMultipleTaskProjectHosts,
  hasMultipleTaskProjectHostsInGroup,
  isTaskProjectGroupSelected,
  selectedTaskProjectGroups
} from './task-project-source-combobox-model'

type TaskProjectSourceStatus = {
  label: string
  title?: string
  disabled?: boolean
}

type TaskProjectSourceComboboxProps = {
  groups: TaskProjectPickerGroup[]
  selected: ReadonlySet<string>
  onChange: (next: ReadonlySet<string>) => void
  onSelectAll: () => void
  getRepoHostLabel?: (repo: Repo) => string | null | undefined
  getRepoSourceStatus?: (repo: Repo) => TaskProjectSourceStatus | null | undefined
  triggerClassName?: string
}

function renderTriggerLabel(
  groups: readonly TaskProjectPickerGroup[],
  selected: ReadonlySet<string>,
  selectedOrganization: TaskRepoOrganization | null,
  t: Translate = translate
): React.JSX.Element {
  if (groups.length === 0) {
    return (
      <span className="text-muted-foreground">
        {t('auto.components.task.project.source.combobox.noProjects', 'No projects')}
      </span>
    )
  }
  const selectedProjectGroups = selectedTaskProjectGroups(groups, selected)
  if (selectedProjectGroups.length === groups.length) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {t('auto.components.task.project.source.combobox.allProjects', 'All projects')}
      </span>
    )
  }
  if (selectedOrganization && selectedProjectGroups.length > 1) {
    return <span className="min-w-0 truncate">{selectedOrganization.label}</span>
  }
  const [first, second, ...rest] = selectedProjectGroups
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
      {first ? (
        <RepoBadgeLabel
          name={first.repo.displayName}
          color={first.repo.badgeColor}
          repo={first.repo}
        />
      ) : null}
      {second ? <span className="text-muted-foreground">, {second.repo.displayName}</span> : null}
      {rest.length > 0 ? <span className="text-muted-foreground">+{rest.length}</span> : null}
    </span>
  )
}

function getProjectDetail(
  group: TaskProjectPickerGroup,
  selected: ReadonlySet<string>,
  showHostLabels: boolean,
  getRepoHostLabel?: (repo: Repo) => string | null | undefined,
  t?: Translate
): string {
  const selectedSource = getSelectedTaskProjectSource(group, selected)
  const hostLabel = showHostLabels ? getRepoHostLabel?.(selectedSource)?.trim() : ''
  if (hasMultipleTaskProjectHostsInGroup(group)) {
    const hostCount = projectHostCountLabel(group.sources.length, t)
    return hostLabel ? `${hostLabel} · ${hostCount}` : hostCount
  }
  return hostLabel ? `${hostLabel} · ${selectedSource.path}` : selectedSource.path
}

function getSourceDetail(repo: Repo, status?: TaskProjectSourceStatus | null): string {
  return status?.label ? `${repo.path} · ${status.label}` : repo.path
}

// cmdk's root turns Enter into a select of the highlighted row.
function keepEnterFromList(event: React.KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.stopPropagation()
  }
}

export default function TaskProjectSourceCombobox({
  groups,
  selected,
  onChange,
  onSelectAll,
  getRepoHostLabel,
  getRepoSourceStatus,
  triggerClassName
}: TaskProjectSourceComboboxProps): React.JSX.Element {
  const t = useTranslate()
  const projectsLabel = t('auto.components.TaskPage.727069bee5', 'Projects')
  const searchLabel = t(
    'auto.components.task.project.source.combobox.searchProjects',
    'Search projects...'
  )
  const [open, setOpen] = useState(false)
  const [sourceMenuProjectKey, setSourceMenuProjectKey] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [commandValue, setCommandValue] = useState('')
  const sourceMenuCloseTimerRef = useRef<number | null>(null)
  const sourceMenuHoverRef = useRef<{
    projectKey: string | null
    row: boolean
    content: boolean
  }>({ projectKey: null, row: false, content: false })
  const enteredProjectKeyRef = useRef<string | null>(null)

  const filteredGroups = useMemo(() => {
    if (isRepoSearchQueryTooLarge(query)) {
      return []
    }
    const trimmed = query.trim()
    if (!trimmed) {
      return groups
    }
    return groups.filter((group) => searchRepos(group.sources, trimmed).length > 0)
  }, [groups, query])
  // Each group's repo is the checkout already chosen for that project, so picking keeps it.
  const organizations = useMemo(
    () => getTaskRepoOrganizations(groups.map((group) => group.repo)),
    [groups]
  )
  const selectedOrganization = getSelectedTaskRepoOrganization(organizations, selected)
  const filteredOrganizations = searchTaskOrganizations(organizations, query)
  const showHostLabels = useMemo(() => hasMultipleTaskProjectHosts(groups), [groups])
  const allSelected =
    groups.length > 0 && selectedTaskProjectGroups(groups, selected).length === groups.length

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setQuery('')
      setSourceMenuProjectKey(null)
      sourceMenuHoverRef.current = { projectKey: null, row: false, content: false }
    }
  }, [])

  const clearSourceMenuCloseTimer = useCallback(() => {
    if (sourceMenuCloseTimerRef.current !== null) {
      window.clearTimeout(sourceMenuCloseTimerRef.current)
      sourceMenuCloseTimerRef.current = null
    }
  }, [])

  const setSourceMenuHover = useCallback(
    (projectKey: string, region: 'row' | 'content', hovered: boolean) => {
      clearSourceMenuCloseTimer()
      if (sourceMenuHoverRef.current.projectKey !== projectKey) {
        sourceMenuHoverRef.current = { projectKey, row: false, content: false }
      }
      sourceMenuHoverRef.current[region] = hovered
      if (hovered) {
        setSourceMenuProjectKey(projectKey)
        return
      }
      sourceMenuCloseTimerRef.current = window.setTimeout(() => {
        const hover = sourceMenuHoverRef.current
        if (hover.projectKey === projectKey && !hover.row && !hover.content) {
          setSourceMenuProjectKey((current) => (current === projectKey ? null : current))
          sourceMenuHoverRef.current = { projectKey: null, row: false, content: false }
        }
        sourceMenuCloseTimerRef.current = null
      }, 100)
    },
    [clearSourceMenuCloseTimer]
  )

  useEffect(() => clearSourceMenuCloseTimer, [clearSourceMenuCloseTimer])

  const toggleProject = useCallback(
    (group: TaskProjectPickerGroup) => {
      const next = new Set(selected)
      const selectedSource = group.sources.find((source) => next.has(source.id))
      if (selectedSource) {
        if (selectedTaskProjectGroups(groups, selected).length <= 1) {
          return
        }
        for (const source of group.sources) {
          next.delete(source.id)
        }
      } else {
        next.add(group.repo.id)
      }
      onChange(next)
    },
    [groups, onChange, selected]
  )

  const selectProjectSource = useCallback(
    (group: TaskProjectPickerGroup, source: Repo) => {
      const status = getRepoSourceStatus?.(source)
      if (status?.disabled) {
        return
      }
      const next = new Set(selected)
      for (const candidate of group.sources) {
        next.delete(candidate.id)
      }
      next.add(source.id)
      onChange(next)
      setSourceMenuProjectKey(null)
      sourceMenuHoverRef.current = { projectKey: null, row: false, content: false }
    },
    [getRepoSourceStatus, onChange, selected]
  )

  const handleSelectAll = useCallback(() => {
    if (allSelected) {
      const first = groups[0]
      if (!first) {
        return
      }
      onChange(new Set([first.repo.id]))
      return
    }
    onSelectAll()
  }, [allSelected, groups, onChange, onSelectAll])

  const toggleOrganization = (organization: TaskRepoOrganization): void => {
    if (organization.key === selectedOrganization?.key) {
      onSelectAll()
      return
    }
    onChange(new Set(organization.repos.map((repo) => repo.id)))
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={projectsLabel}
          className={cn('h-8 w-full justify-between px-3 text-xs font-normal', triggerClassName)}
        >
          {renderTriggerLabel(groups, selected, selectedOrganization, t)}
          <ChevronsUpDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(360px,calc(100vw-1rem))] min-w-[var(--radix-popover-trigger-width)] p-0"
      >
        <Command shouldFilter={false} value={commandValue} onValueChange={setCommandValue}>
          <CommandInput
            autoFocus
            placeholder={searchLabel}
            value={query}
            onValueChange={setQuery}
            className="text-xs"
          />
          <div className="border-b border-border" onKeyDown={keepEnterFromList}>
            <button
              type="button"
              onClick={handleSelectAll}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setCommandValue('')}
              className={cn(
                'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent hover:text-accent-foreground',
                allSelected && 'opacity-80'
              )}
            >
              <Check
                className={cn(
                  'size-3 text-muted-foreground',
                  allSelected ? 'opacity-70' : 'opacity-0'
                )}
              />
              <span>
                {t('auto.components.task.project.source.combobox.allProjects', 'All projects')}
              </span>
            </button>
          </div>
          <CommandList>
            {filteredGroups.length === 0 && filteredOrganizations.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                {t(
                  'auto.components.task.project.source.combobox.noMatches',
                  'No projects match your search.'
                )}
              </div>
            ) : null}
            <TaskProjectOrganizationSection
              organizations={filteredOrganizations}
              selectedKey={selectedOrganization?.key}
              onToggle={toggleOrganization}
            />
            {filteredGroups.map((group) => {
              const selectedProject = isTaskProjectGroupSelected(group, selected)
              const selectedSource = getSelectedTaskProjectSource(group, selected)
              const detail = getProjectDetail(group, selected, showHostLabels, getRepoHostLabel, t)
              const hasSourceMenu = group.sources.length > 1
              const showSourceHostLabels = hasMultipleTaskProjectHostsInGroup(group)
              return (
                <div
                  key={group.projectKey}
                  // Arrow-key scrolling under a resting pointer fires mouseenter, so wait for a move.
                  onMouseEnter={() => {
                    enteredProjectKeyRef.current = group.projectKey
                  }}
                  onMouseMove={() => {
                    setCommandValue(group.projectKey)
                    if (hasSourceMenu && enteredProjectKeyRef.current === group.projectKey) {
                      setSourceMenuHover(group.projectKey, 'row', true)
                    }
                    enteredProjectKeyRef.current = null
                  }}
                  onMouseLeave={() => {
                    // Without a move this row never took over, so another row's close timer must keep running.
                    if (hasSourceMenu && enteredProjectKeyRef.current !== group.projectKey) {
                      setSourceMenuHover(group.projectKey, 'row', false)
                    }
                  }}
                  className={cn(
                    'group/source-row flex items-stretch transition-colors',
                    commandValue === group.projectKey && 'bg-accent text-accent-foreground'
                  )}
                >
                  <CommandItem
                    value={group.projectKey}
                    density="flush"
                    className="min-w-0 flex-1"
                    onSelect={() => toggleProject(group)}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-xs">
                      <Check
                        className={cn(
                          'size-3 text-muted-foreground',
                          selectedProject ? 'opacity-70' : 'opacity-0'
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <RepoBadgeLabel
                            name={group.repo.displayName}
                            color={group.repo.badgeColor}
                            repo={group.repo}
                            className="max-w-full"
                          />
                        </span>
                        <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
                          {detail}
                        </p>
                      </div>
                    </div>
                  </CommandItem>
                  {hasSourceMenu ? (
                    <div className="flex shrink-0" onKeyDown={keepEnterFromList}>
                      <Popover
                        open={sourceMenuProjectKey === group.projectKey}
                        onOpenChange={(nextOpen) =>
                          setSourceMenuProjectKey(nextOpen ? group.projectKey : null)
                        }
                      >
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            title={t(
                              'auto.components.task.project.source.combobox.chooseSource',
                              'Choose task source'
                            )}
                            onClick={(event) => {
                              // Pointing opens the menu, so a click must not close it. Keys may toggle it.
                              if (event.detail !== 0) {
                                event.preventDefault()
                              }
                              event.stopPropagation()
                            }}
                            onMouseDown={(event) => event.preventDefault()}
                            className="flex w-8 shrink-0 items-center justify-center text-muted-foreground"
                          >
                            <ChevronRight className="size-3.5" />
                          </button>
                        </PopoverTrigger>
                        <PopoverContent
                          side="right"
                          align="start"
                          sideOffset={6}
                          className="w-[min(280px,calc(100vw-1rem))] p-1"
                          onMouseEnter={() => setSourceMenuHover(group.projectKey, 'content', true)}
                          onMouseLeave={() =>
                            setSourceMenuHover(group.projectKey, 'content', false)
                          }
                        >
                          <div className="py-1">
                            {group.sources.map((source) => {
                              const status = getRepoSourceStatus?.(source)
                              const sourceSelected = source.id === selectedSource.id
                              const sourceDetail = getSourceDetail(source, status)
                              return (
                                <button
                                  key={source.id}
                                  type="button"
                                  disabled={status?.disabled}
                                  title={status?.title}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => selectProjectSource(group, source)}
                                  className={cn(
                                    'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground',
                                    status?.disabled && 'cursor-not-allowed opacity-50'
                                  )}
                                >
                                  <Check
                                    className={cn(
                                      'size-3 text-muted-foreground',
                                      sourceSelected ? 'opacity-70' : 'opacity-0'
                                    )}
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-xs">
                                      {showSourceHostLabels
                                        ? (getRepoHostLabel?.(source) ?? source.displayName)
                                        : source.displayName}
                                    </div>
                                    <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
                                      {sourceDetail}
                                    </p>
                                  </div>
                                </button>
                              )
                            })}
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
