import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronsUpDown, Plus, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { COMBOBOX_MENU_ROW } from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'
import { openManageProjectsSettings } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isRepoSearchQueryTooLarge, searchRepos } from '@/lib/workspace/catalog/repo-search'
import { cn } from '@/lib/class-names'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { projectHostCountLabel } from '@/components/host-picker/project-host-count-label'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Bot } from '../../../../../shared/bot-types'
import { filterAutomationProjectBots } from './automation-picker-search'
import {
  getAutomationProjectGroupForRepo,
  getAutomationProjectGroups,
  getAutomationProjectRepoDetail,
  hasMultipleAutomationProjectHosts,
  getAutomationProjectSelectedSource
} from './automation-project-groups'
import { AutomationProjectOptionRow } from './AutomationProjectOptionRow'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { AutomationBotTargetOptions } from './AutomationBotTargetOptions'
import { botTargetLabel } from './automation-bot-target-label'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'

type BotTargetOption = Pick<Bot, 'id' | 'name' | 'avatar' | 'hostId'>

type AutomationProjectComboboxProps = {
  repos: readonly Repo[]
  recordedProject?: { id: string; label: string }
  value: string
  onValueChange: (repoId: string) => void
  placeholder?: string
  triggerClassName?: string
  getRepoHostLabel?: (repo: Repo) => string | null | undefined
  allowAddProject?: boolean
  /** Bots offered as targets beside projects; choosing one runs the automation as that bot. */
  bots?: readonly BotTargetOption[]
  selectedBot?: BotTargetOption | null
  onBotChange?: (bot: BotRef) => void
  onManageProjects?: (repoId: string | null) => void
}

const NO_BOTS: readonly BotTargetOption[] = []

export default function AutomationProjectCombobox({
  repos,
  recordedProject,
  value,
  onValueChange,
  placeholder = 'Select project',
  triggerClassName,
  getRepoHostLabel,
  allowAddProject = true,
  bots = NO_BOTS,
  selectedBot = null,
  onBotChange,
  onManageProjects = openManageProjectsSettings
}: AutomationProjectComboboxProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [commandValue, setCommandValue] = useState('')
  const [hostMenuProjectKey, setHostMenuProjectKey] = useState<string | null>(null)
  const hostMenuCloseTimerRef = useRef<number | null>(null)
  const hostMenuHoverRef = useRef<{
    projectKey: string | null
    row: boolean
    content: boolean
  }>({ projectKey: null, row: false, content: false })
  const addRepo = appStoreActions.addRepo
  const fetchWorktrees = appStoreActions.fetchWorktrees
  const [isAdding, setIsAdding] = useState(false)
  const selectionVersionRef = useRef(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const focusFrameRef = useRef<number | null>(null)
  const mountedRef = useMountedRef()

  const groups = useMemo(() => getAutomationProjectGroups(repos, value), [repos, value])
  const selectedGroup = getAutomationProjectGroupForRepo(groups, value)
  const recordedChoice =
    recordedProject && !repos.some((repo) => repo.id === recordedProject.id)
      ? recordedProject
      : null
  const selectedRepo =
    !selectedBot && selectedGroup ? getAutomationProjectSelectedSource(selectedGroup, value) : null
  const showHostLabels = useMemo(() => hasMultipleAutomationProjectHosts(repos), [repos])
  const ambiguousProjectNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of groups) {
      counts.set(group.repo.displayName, (counts.get(group.repo.displayName) ?? 0) + 1)
    }
    return new Set(
      groups
        .filter((group) => (counts.get(group.repo.displayName) ?? 0) > 1)
        .map((group) => group.repo.displayName)
    )
  }, [groups])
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
  const filteredBots = useMemo(() => filterAutomationProjectBots(bots, query), [bots, query])
  const showRecordedChoice =
    recordedChoice !== null &&
    filterAutomationProjectBots([{ name: recordedChoice.label }], query).length > 0

  const cancelFocusFrame = useCallback((): void => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = null
    }
  }, [])

  const setInputNode = useCallback(
    (node: HTMLInputElement | null): void => {
      if (node === null) {
        cancelFocusFrame()
      }
      inputRef.current = node
    },
    [cancelFocusFrame]
  )

  const focusSearchInput = useCallback(() => {
    cancelFocusFrame()
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      inputRef.current?.focus()
    })
  }, [cancelFocusFrame])

  const clearHostMenuCloseTimer = useCallback(() => {
    if (hostMenuCloseTimerRef.current !== null) {
      window.clearTimeout(hostMenuCloseTimerRef.current)
      hostMenuCloseTimerRef.current = null
    }
  }, [])

  const resetHostMenuHover = useCallback(() => {
    hostMenuHoverRef.current = { projectKey: null, row: false, content: false }
  }, [])

  const setHostMenuHover = useCallback(
    (projectKey: string, region: 'row' | 'content', hovered: boolean) => {
      clearHostMenuCloseTimer()
      if (hostMenuHoverRef.current.projectKey !== projectKey) {
        hostMenuHoverRef.current = { projectKey, row: false, content: false }
      }
      hostMenuHoverRef.current[region] = hovered
      if (hovered) {
        setHostMenuProjectKey(projectKey)
        return
      }
      hostMenuCloseTimerRef.current = window.setTimeout(() => {
        const hover = hostMenuHoverRef.current
        if (hover.projectKey === projectKey && !hover.row && !hover.content) {
          setHostMenuProjectKey((current) => (current === projectKey ? null : current))
          resetHostMenuHover()
        }
        hostMenuCloseTimerRef.current = null
      }, 100)
    },
    [clearHostMenuCloseTimer, resetHostMenuHover]
  )

  useEffect(() => clearHostMenuCloseTimer, [clearHostMenuCloseTimer])

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (nextOpen) {
        setCommandValue(selectedBot ? botRefKey(selectedBot) : value)
        return
      }
      cancelFocusFrame()
      setQuery('')
      setHostMenuProjectKey(null)
      resetHostMenuHover()
    },
    [cancelFocusFrame, resetHostMenuHover, selectedBot, value]
  )

  const handleSelect = useCallback(
    (repoId: string) => {
      selectionVersionRef.current += 1
      onValueChange(repoId)
      setOpen(false)
      setQuery('')
      setHostMenuProjectKey(null)
      resetHostMenuHover()
    },
    [onValueChange, resetHostMenuHover]
  )

  const handleSelectBot = (bot: BotRef): void => {
    selectionVersionRef.current += 1
    onBotChange?.(bot)
    handleOpenChange(false)
  }

  const handleAddFolder = useCallback(async () => {
    if (isAdding) {
      return
    }
    const version = selectionVersionRef.current
    setIsAdding(true)
    try {
      const repo = await addRepo()
      if (repo) {
        if (isGitRepoKind(repo)) {
          await fetchWorktrees(repo.id)
        }
        // A later pick wins even when the user picked the original project again.
        if (mountedRef.current && selectionVersionRef.current === version) {
          handleSelect(repo.id)
        }
      }
    } finally {
      if (mountedRef.current) {
        setIsAdding(false)
      }
    }
  }, [addRepo, fetchWorktrees, handleSelect, isAdding, mountedRef])

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={placeholder}
          className={cn(
            'h-8 min-w-[184px] justify-between px-3 text-xs font-normal',
            triggerClassName
          )}
        >
          {selectedBot ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <BotAvatar bot={selectedBot} className="size-4 rounded-[4px] text-3xs" />
              <span className="truncate">{botTargetLabel(selectedBot.name)}</span>
            </span>
          ) : recordedChoice?.id === value ? (
            recordedChoice.label
          ) : selectedRepo ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <RepoBadgeLabel
                name={selectedRepo.displayName}
                color={selectedRepo.badgeColor}
                repo={selectedRepo}
              />
            </span>
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
          <ChevronsUpDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-[16rem] p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusSearchInput()
        }}
      >
        <Command shouldFilter={false} value={commandValue} onValueChange={setCommandValue}>
          <CommandInput
            ref={setInputNode}
            placeholder={
              bots.length > 0
                ? t('automations.botTarget.search', 'Search bots and projects...')
                : t(
                    'auto.components.automations.AutomationProjectCombobox.search',
                    'Search projects/folders...'
                  )
            }
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <div className="p-1">
              {/* Bots first: a long project list would push them out of view. */}
              <AutomationBotTargetOptions
                bots={filteredBots}
                selectedBot={selectedBot}
                onSelect={handleSelectBot}
              />
              {showRecordedChoice ? (
                <CommandItem
                  value={recordedChoice.id}
                  density="menu"
                  className="min-h-9"
                  onSelect={() => handleSelect(recordedChoice.id)}
                >
                  {recordedChoice.label}
                </CommandItem>
              ) : null}
              {filteredGroups.length === 0 && filteredBots.length === 0 && !showRecordedChoice ? (
                <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                  {bots.length > 0
                    ? t(
                        'automations.botTarget.searchEmpty',
                        'No bots or projects match your search.'
                      )
                    : t(
                        'auto.components.automations.AutomationProjectCombobox.empty',
                        'No projects/folders match your search.'
                      )}
                </div>
              ) : null}
              {filteredGroups.map((group) => {
                const selectedSource = getAutomationProjectSelectedSource(group, value)
                const selectedProject = group.sources.some((source) => source.id === value)
                const hasHostMenu = hasMultipleAutomationProjectHosts(group.sources)
                const hostLabel = showHostLabels ? getRepoHostLabel?.(selectedSource) : null
                const detail = hasHostMenu
                  ? `${hostLabel?.trim() || getRepoExecutionHostId(selectedSource)} · ${projectHostCountLabel(group.sources.length, t)}`
                  : getAutomationProjectRepoDetail(selectedSource, hostLabel)
                return (
                  <AutomationProjectOptionRow
                    key={group.projectKey}
                    repo={group.repo}
                    sources={group.sources}
                    selectedSource={selectedSource}
                    selectedProject={selectedProject}
                    highlighted={commandValue === group.repo.id}
                    hasHostMenu={hasHostMenu}
                    hostMenuOpen={hostMenuProjectKey === group.projectKey}
                    detail={detail}
                    showDetail={
                      Boolean(detail) && ambiguousProjectNames.has(group.repo.displayName)
                    }
                    showHostLabels={showHostLabels}
                    getRepoHostLabel={getRepoHostLabel}
                    onHighlight={() => setCommandValue(group.repo.id)}
                    onHostMenuHover={(region, hovered) =>
                      setHostMenuHover(group.projectKey, region, hovered)
                    }
                    onHostMenuOpenChange={(nextOpen) =>
                      setHostMenuProjectKey(nextOpen ? group.projectKey : null)
                    }
                    onSelect={handleSelect}
                  />
                )
              })}
            </div>
          </CommandList>
          {allowAddProject ? (
            <div
              className="border-t border-border p-1"
              onKeyDown={(event) => {
                // cmdk's root turns Enter into a select of the highlighted row.
                if (event.key === 'Enter') {
                  event.stopPropagation()
                }
              }}
            >
              <button
                type="button"
                disabled={isAdding}
                onClick={() => void handleAddFolder()}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setCommandValue('')}
                className={cn(
                  COMBOBOX_MENU_ROW,
                  'w-full text-left hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50'
                )}
              >
                <Plus className="size-3.5 text-muted-foreground" />
                <span>
                  {isAdding
                    ? t(
                        'auto.components.automations.AutomationProjectCombobox.adding',
                        'Adding project…'
                      )
                    : t(
                        'auto.components.automations.AutomationProjectCombobox.addProject',
                        'Add project'
                      )}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onManageProjects(selectedRepo?.id ?? null)
                }}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setCommandValue('')}
                className={cn(
                  COMBOBOX_MENU_ROW,
                  'w-full text-left hover:bg-accent hover:text-accent-foreground'
                )}
              >
                <Settings className="size-3.5 text-muted-foreground" />
                <span>
                  {t(
                    'auto.components.new.workspace.ProjectCombobox.manageProjects',
                    'Manage projects'
                  )}
                </span>
              </button>
            </div>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  )
}
