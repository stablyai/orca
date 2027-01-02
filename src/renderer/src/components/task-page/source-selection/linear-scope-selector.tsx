import { useCallback, useMemo, useState } from 'react'
import { Check, ChevronDown, KeyRound } from 'lucide-react'
import type {
  LinearTeam,
  LinearWorkspace,
  LinearWorkspaceSelection
} from '#shared/linear/workspace-types'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type LinearScopeSelectorProps = {
  workspaces: LinearWorkspace[]
  selectedWorkspaceId: LinearWorkspaceSelection | null
  teams: LinearTeam[]
  selectedTeamIds: ReadonlySet<string>
  teamSelectionIsStickyAll: boolean
  onWorkspaceChange: (workspaceId: LinearWorkspaceSelection) => void
  onTeamSelectionChange: (next: ReadonlySet<string>, persisted: string[] | null) => void
  onAddTeamAccess: () => void
  onOpen?: () => void
  className?: string
}

type LinearScopeLabelInput = Pick<
  LinearScopeSelectorProps,
  'workspaces' | 'selectedWorkspaceId' | 'teams' | 'selectedTeamIds' | 'teamSelectionIsStickyAll'
>

type LinearScopeTeamSelectionInput = {
  teams: LinearTeam[]
  currentSelectedTeamIds: ReadonlySet<string>
  nextSelectedTeamIds: ReadonlySet<string>
}

const NO_TEAMS: ReadonlySet<string> = new Set()

export const LINEAR_SCOPE_TEAM_FILTER_QUERY_MAX_BYTES = 2 * 1024

function isLinearScopeTeamFilterQueryTooLarge(
  query: string,
  maxBytes = LINEAR_SCOPE_TEAM_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function filterLinearScopeTeams(
  teams: LinearTeam[],
  query: string,
  workspaceById: ReadonlyMap<string, LinearWorkspace>
): LinearTeam[] {
  if (isLinearScopeTeamFilterQueryTooLarge(query)) {
    return []
  }
  const trimmed = query.trim()
  if (!trimmed) {
    return teams
  }
  const searchQuery = toComposedSearchQuery(foldSearchText(trimmed))
  return teams.filter((team) => {
    const workspaceName =
      team.workspaceName ??
      (team.workspaceId ? workspaceById.get(team.workspaceId)?.organizationName : '')
    return [team.name, team.key, workspaceName ?? ''].some((value) =>
      includesComposedSearchText(foldSearchText(value), searchQuery)
    )
  })
}

export function normalizeLinearScopeTeamSelection({
  teams,
  currentSelectedTeamIds,
  nextSelectedTeamIds
}: LinearScopeTeamSelectionInput): {
  selectedTeamIds: ReadonlySet<string>
  persisted: string[] | null
} {
  const visibleIds = teams.map((team) => team.id)
  if (visibleIds.length === 0) {
    return { selectedTeamIds: new Set(), persisted: null }
  }

  const visibleIdSet = new Set(visibleIds)
  const next = new Set([...nextSelectedTeamIds].filter((id) => visibleIdSet.has(id)))
  if (next.size === 0) {
    const current = [...currentSelectedTeamIds].filter((id) => visibleIdSet.has(id))
    const fallback = current.length > 0 ? current : visibleIds
    return {
      selectedTeamIds: new Set(fallback),
      persisted: fallback.length === visibleIds.length ? null : fallback
    }
  }

  if (next.size === visibleIds.length) {
    return { selectedTeamIds: new Set(visibleIds), persisted: null }
  }

  return { selectedTeamIds: next, persisted: [...next] }
}

function summarizeTeamKeys(
  teams: LinearTeam[],
  selectedTeamIds: ReadonlySet<string>,
  options: { activeAllWorkspaces: boolean; multipleWorkspaces: boolean },
  t: Translate = translate
): string {
  const selectedTeams = teams.filter((team) => selectedTeamIds.has(team.id))

  if (options.activeAllWorkspaces && options.multipleWorkspaces) {
    const workspaceIds = new Set(selectedTeams.map((team) => team.workspaceId ?? ''))
    const keys = selectedTeams.map((team) => team.key)
    const keyCount = new Set(keys).size
    if (workspaceIds.size > 1 || keyCount < keys.length) {
      return t('auto.components.linear.scope.selector.teamCount', '{{count}} teams', {
        count: selectedTeams.length,
        defaultValue_one: '{{count}} team'
      })
    }
  }

  const [first, second, ...rest] = selectedTeams
  const labels = [first?.key, second?.key].filter(Boolean)
  return `${labels.join(', ')}${rest.length > 0 ? ` +${rest.length}` : ''}`
}

export function getLinearScopeTriggerLabel(
  {
    workspaces,
    selectedWorkspaceId,
    teams,
    selectedTeamIds,
    teamSelectionIsStickyAll
  }: LinearScopeLabelInput,
  t: Translate = translate
): string {
  const multipleWorkspaces = workspaces.length > 1
  const activeAllWorkspaces = selectedWorkspaceId === 'all'
  const selectedWorkspace =
    selectedWorkspaceId && selectedWorkspaceId !== 'all'
      ? workspaces.find((workspace) => workspace.id === selectedWorkspaceId)
      : null
  const allVisibleTeamsSelected =
    teams.length > 0 && teams.every((team) => selectedTeamIds.has(team.id))
  const allTeams =
    teamSelectionIsStickyAll ||
    allVisibleTeamsSelected ||
    !teams.some((team) => selectedTeamIds.has(team.id))
  const teamLabel = allTeams
    ? t('auto.components.linear.scope.selector.7783361266', 'All teams')
    : summarizeTeamKeys(teams, selectedTeamIds, { activeAllWorkspaces, multipleWorkspaces }, t)

  if (!multipleWorkspaces) {
    return teamLabel
  }
  if (activeAllWorkspaces) {
    const allWorkspaces = t('auto.components.linear.scope.selector.a14ce4df2b', 'All workspaces')
    return allTeams ? allWorkspaces : `${allWorkspaces} / ${teamLabel}`
  }
  return `${selectedWorkspace?.organizationName ?? 'Linear'} / ${teamLabel}`
}

export function LinearScopeSelector({
  workspaces,
  selectedWorkspaceId,
  teams,
  selectedTeamIds,
  teamSelectionIsStickyAll,
  onWorkspaceChange,
  onTeamSelectionChange,
  onAddTeamAccess,
  onOpen,
  className
}: LinearScopeSelectorProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [commandValue, setCommandValue] = useState('')
  const [teamsCleared, setTeamsCleared] = useState(false)
  const workspaceById = useMemo(
    () => new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    [workspaces]
  )
  const triggerLabel = getLinearScopeTriggerLabel(
    {
      workspaces,
      selectedWorkspaceId,
      teams,
      selectedTeamIds,
      teamSelectionIsStickyAll
    },
    t
  )
  const showWorkspaceNames = selectedWorkspaceId === 'all' || workspaces.length > 1
  // Only the open list shows a cleared selection; the saved one stays until a team is picked.
  const checkedTeamIds = teamsCleared ? NO_TEAMS : selectedTeamIds
  const allTeamsChecked =
    !teamsCleared &&
    (teamSelectionIsStickyAll ||
      (teams.length > 0 && teams.every((team) => selectedTeamIds.has(team.id))))
  const filteredTeams = useMemo(
    () => filterLinearScopeTeams(teams, query, workspaceById),
    [query, teams, workspaceById]
  )

  const closeSelector = useCallback(() => {
    setOpen(false)
    setQuery('')
    setCommandValue('')
    setTeamsCleared(false)
  }, [])

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        closeSelector()
        return
      }
      setOpen(true)
      onOpen?.()
    },
    [closeSelector, onOpen]
  )

  const commitTeamSelection = useCallback(
    (nextSelectedTeamIds: ReadonlySet<string>) => {
      const normalized = normalizeLinearScopeTeamSelection({
        teams,
        currentSelectedTeamIds: selectedTeamIds,
        nextSelectedTeamIds
      })
      onTeamSelectionChange(normalized.selectedTeamIds, normalized.persisted)
    },
    [onTeamSelectionChange, selectedTeamIds, teams]
  )

  const handleAllTeams = useCallback(() => {
    setTeamsCleared(allTeamsChecked)
    if (!allTeamsChecked) {
      onTeamSelectionChange(new Set(teams.map((team) => team.id)), null)
    }
  }, [allTeamsChecked, onTeamSelectionChange, teams])

  const handleTeamToggle = useCallback(
    (teamId: string) => {
      const next = new Set(checkedTeamIds)
      if (next.has(teamId)) {
        next.delete(teamId)
      } else {
        next.add(teamId)
      }
      setTeamsCleared(false)
      commitTeamSelection(next)
    },
    [checkedTeamIds, commitTeamSelection]
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-label={t('auto.components.linear.scope.selector.e1ae6bebb0', 'Teams')}
          aria-expanded={open}
          className={cn(
            'h-8 w-[220px] max-w-[calc(100vw-5rem)] justify-between rounded-md border-border/50 bg-muted/50 px-2 text-xs font-medium shadow-sm transition hover:bg-muted/50 focus:ring-2 focus:ring-ring/20 focus:outline-none',
            className
          )}
        >
          <span className="min-w-0 truncate">{triggerLabel}</span>
          <ChevronDown className="size-3.5 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(380px,calc(100vw-1rem))] p-0">
        <Command shouldFilter={false} value={commandValue} onValueChange={setCommandValue}>
          <CommandInput
            autoFocus
            placeholder={t('auto.components.linear.scope.selector.89f6580dbf', 'Search teams...')}
            value={query}
            onValueChange={setQuery}
            className="text-xs"
          />
          <CommandList className="max-h-[360px] scrollbar-sleek">
            {workspaces.length > 1 ? (
              <div className="border-b border-border py-1">
                <div className="px-3 pb-1 pt-1 text-[11px] font-medium uppercase text-muted-foreground">
                  {t('auto.components.linear.scope.selector.05baa5ae90', 'Workspace')}
                </div>
                <CommandItem
                  value="workspace:all"
                  onSelect={() => {
                    onWorkspaceChange('all')
                    closeSelector()
                  }}
                  className="items-center gap-2 px-3 py-1.5 text-xs"
                >
                  <Check
                    className={cn(
                      'size-3 text-muted-foreground',
                      selectedWorkspaceId === 'all' ? 'opacity-70' : 'opacity-0'
                    )}
                  />
                  <span>
                    {t('auto.components.linear.scope.selector.a14ce4df2b', 'All workspaces')}
                  </span>
                </CommandItem>
                {workspaces.map((workspace) => (
                  <CommandItem
                    key={workspace.id}
                    value={`workspace:${workspace.id}`}
                    onSelect={() => {
                      onWorkspaceChange(workspace.id)
                      closeSelector()
                    }}
                    className="items-center gap-2 px-3 py-1.5 text-xs"
                  >
                    <Check
                      className={cn(
                        'size-3 text-muted-foreground',
                        selectedWorkspaceId === workspace.id ? 'opacity-70' : 'opacity-0'
                      )}
                    />
                    <span className="min-w-0 truncate">{workspace.organizationName}</span>
                  </CommandItem>
                ))}
              </div>
            ) : null}
            <div className="border-b border-border py-1">
              <div className="px-3 pb-1 pt-1 text-[11px] font-medium uppercase text-muted-foreground">
                {t('auto.components.linear.scope.selector.e1ae6bebb0', 'Teams')}
              </div>
              <CommandItem
                value="teams:all"
                aria-checked={allTeamsChecked}
                onSelect={() => handleAllTeams()}
                className="items-center gap-2 px-3 py-1.5 text-xs"
              >
                <Check
                  className={cn(
                    'size-3 text-muted-foreground',
                    allTeamsChecked ? 'opacity-70' : 'opacity-0'
                  )}
                />
                <span>{t('auto.components.linear.scope.selector.7783361266', 'All teams')}</span>
              </CommandItem>
            </div>
            {filteredTeams.length > 0 ? (
              filteredTeams.map((team) => {
                const isSelected = checkedTeamIds.has(team.id)
                const workspaceName =
                  team.workspaceName ??
                  (team.workspaceId ? workspaceById.get(team.workspaceId)?.organizationName : null)
                return (
                  <CommandItem
                    key={`${team.workspaceId ?? 'workspace'}:${team.id}`}
                    value={`${team.workspaceId ?? 'workspace'}:${team.id}`}
                    aria-checked={isSelected}
                    onSelect={() => handleTeamToggle(team.id)}
                    className="items-center gap-2 px-3 py-1.5 text-xs"
                  >
                    <Check
                      className={cn(
                        'size-3 text-muted-foreground',
                        isSelected ? 'opacity-70' : 'opacity-0'
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="min-w-0 truncate">{team.name}</span>
                        <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[9px] font-medium leading-none text-muted-foreground">
                          {team.key}
                        </span>
                      </div>
                      {showWorkspaceNames && workspaceName ? (
                        <div className="truncate text-[11px] text-muted-foreground">
                          {workspaceName}
                        </div>
                      ) : null}
                    </div>
                  </CommandItem>
                )
              })
            ) : (
              <div className="px-3 py-5 text-xs leading-relaxed text-muted-foreground">
                {query.trim()
                  ? t(
                      'auto.components.linear.scope.selector.405b33c378',
                      'No fetched teams match your search.'
                    )
                  : t(
                      'auto.components.linear.scope.selector.b3488fad3c',
                      'No teams were fetched. Access can depend on key scope, private-team membership, archived teams, permissions, or a fetch failure.'
                    )}
              </div>
            )}
          </CommandList>
        </Command>
        <div className="border-t border-border p-1">
          <button
            type="button"
            onClick={() => {
              closeSelector()
              onAddTeamAccess()
            }}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-foreground transition hover:bg-accent hover:text-accent-foreground"
          >
            <KeyRound className="size-3.5 text-muted-foreground" />
            <span>{t('auto.components.linear.scope.selector.91c8871dad', 'Add team access')}</span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
