import { Suspense, useCallback, useMemo, useState, type RefObject } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Check, Plus, Settings, X } from 'lucide-react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  BOTS_MULTI_PROJECT_BINDING_RUNTIME_CAPABILITY,
  BOTS_PROJECT_BINDING_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { BOT_MAX_BOUND_PROJECTS } from '#shared/bot-types'
import type { Project } from '#shared/project/project-types'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import { composeQuickOpenText } from '#shared/quick-open/quick-open-path-search'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { RepoMark, type RepoMarkRepo } from '@/components/repo/RepoMark'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useComposerHostedAddProject } from '@/components/new-workspace/project-selection/use-composer-hosted-add-project'

const HostedAddRepoDialog = lazyWithRetry(
  () => import('@/components/sidebar/project-admission/dialog/AddRepoDialog'),
  { reloadKey: 'bot-hosted-add-repo-dialog' }
)

const skipGroupImport = (): boolean => false

export function useBotHostedAddProject(
  hostId: ExecutionHostId,
  nameInputRef: RefObject<HTMLInputElement | null>,
  selectAddedProjectRepo: (repoId: string) => void
) {
  return useComposerHostedAddProject({
    nameInputRef,
    defaultHostId: hostId,
    selectAddedProjectRepo,
    selectAddedProjectGroup: skipGroupImport
  })
}

export function useNewBotProjectField(
  hostId: ExecutionHostId,
  initialProjectId: string | undefined,
  offerSourceHostId: ExecutionHostId | undefined,
  nameInputRef: RefObject<HTMLInputElement | null>
) {
  const selection = useBotProjectSelection(hostId, initialProjectId, offerSourceHostId)
  const addProject = useBotHostedAddProject(hostId, nameInputRef, selection.selectAddedRepo)
  return { ...selection, addProject }
}

export type NewBotProjectField = ReturnType<typeof useNewBotProjectField>

export function BotHostedAddProjectDialog({
  field
}: {
  field: NewBotProjectField
}): React.JSX.Element | null {
  if (!field.addProject.addProjectMounted) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <HostedAddRepoDialog hosted={field.addProject.addProjectController} />
    </Suspense>
  )
}

/** Projects available on `hostId`, sorted by display name. */
export function useBotHostProjects(hostId: ExecutionHostId): Project[] {
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')

  return useMemo(
    () =>
      projects
        .filter((project) => getProjectHostIds(project, projectHostSetups, repos).has(hostId))
        .sort((left, right) => left.displayName.localeCompare(right.displayName)),
    [hostId, projectHostSetups, projects, repos]
  )
}

export function useBotProjectSelection(
  hostId: ExecutionHostId,
  initialProjectId?: string,
  offerSourceHostId?: ExecutionHostId
) {
  const hostSupports = useBotHostHas(hostId, BOTS_PROJECT_BINDING_RUNTIME_CAPABILITY)
  const sourceSupports = useBotHostHas(
    offerSourceHostId ?? hostId,
    BOTS_PROJECT_BINDING_RUNTIME_CAPABILITY
  )
  const supported = hostSupports && sourceSupports
  const hostMultiSupports = useBotHostHas(hostId, BOTS_MULTI_PROJECT_BINDING_RUNTIME_CAPABILITY)
  const sourceMultiSupports = useBotHostHas(
    offerSourceHostId ?? hostId,
    BOTS_MULTI_PROJECT_BINDING_RUNTIME_CAPABILITY
  )
  const multiSupported = hostMultiSupports && sourceMultiSupports
  const initialIds = useMemo(() => (initialProjectId ? [initialProjectId] : []), [initialProjectId])
  const [selected, setSelected] = useState<string[]>(initialIds)
  const [userEdited, setUserEdited] = useState(false)
  const hostProjects = useBotHostProjects(hostId)
  const availableIds = useMemo(
    () => new Set(hostProjects.map((project) => project.id)),
    [hostProjects]
  )
  const projectIds = supported ? selected.filter((id) => availableIds.has(id)) : []
  const initialAvailableIds = supported ? initialIds.filter((id) => availableIds.has(id)) : []
  const projectId = projectIds[0] ?? null
  const setProjectIds = useCallback(
    (next: string[]): void => {
      setUserEdited(true)
      setSelected(multiSupported ? next : next.slice(0, 1))
    },
    [multiSupported]
  )
  const toggleProject = useCallback(
    (projectId: string): void => {
      setUserEdited(true)
      setSelected((prev) => {
        if (prev.includes(projectId)) {
          return prev.filter((id) => id !== projectId)
        }
        if (!multiSupported) {
          return [projectId]
        }
        const visibleCount = prev.filter((id) => availableIds.has(id)).length
        return visibleCount >= BOT_MAX_BOUND_PROJECTS ? prev : [...prev, projectId]
      })
    },
    [availableIds, multiSupported]
  )
  const selectAddedRepo = useCallback(
    (repoId: string): void => {
      const state = useAppStore.getState()
      const nextProjectId =
        state.projectHostSetups.find((setup) => setup.repoId === repoId)?.projectId ??
        state.projects.find((project) => project.sourceRepoIds.includes(repoId))?.id ??
        null
      if (!nextProjectId) {
        return
      }
      setUserEdited(true)
      setSelected((prev) => {
        if (prev.includes(nextProjectId)) {
          return prev
        }
        if (!multiSupported) {
          return [nextProjectId]
        }
        const visibleCount = prev.filter((id) => availableIds.has(id)).length
        return visibleCount >= BOT_MAX_BOUND_PROJECTS ? prev : [...prev, nextProjectId]
      })
    },
    [availableIds, multiSupported]
  )
  const reset = useCallback((): void => {
    setUserEdited(false)
    setSelected(initialIds)
  }, [initialIds])
  const dirty =
    userEdited &&
    (projectIds.length !== initialAvailableIds.length ||
      projectIds.some((id, index) => id !== initialAvailableIds[index]))

  return {
    supported,
    multiSupported,
    projectId,
    projectIds,
    dirty,
    setProjectIds,
    toggleProject,
    selectAddedRepo,
    reset
  }
}

type BotProjectPickerProps = {
  hostId: ExecutionHostId
  field: NewBotProjectField
  onManageProjects?: (repoId: string | null) => void
  disabled?: boolean
}

export function BotProjectMark({ project }: { project: Project }): React.JSX.Element {
  const repos = useAppStoreKey('repos')
  const primaryRepo =
    repos.find((repo) => project.sourceRepoIds.includes(repo.id)) ??
    (project.members
      ? repos.find((repo) => project.members?.some((member) => member.repoId === repo.id))
      : undefined)
  const markRepo: RepoMarkRepo = primaryRepo ?? {
    id: project.id,
    displayName: project.displayName,
    badgeColor: project.badgeColor,
    repoIcon: project.repoIcon ?? null,
    addedAt: project.createdAt
  }
  return <RepoMark repo={markRepo} size="sm" />
}

export function BotProjectPicker({
  hostId,
  field,
  onManageProjects,
  disabled
}: BotProjectPickerProps): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const availableProjects = useBotHostProjects(hostId)
  if (!field.supported) {
    return null
  }
  const projectIds = field.projectIds
  const selectedProjects = projectIds
    .map((id) => availableProjects.find((project) => project.id === id))
    .filter((project): project is Project => project !== undefined)
  const onToggleProject = field.toggleProject
  const onAddProject = field.addProject.handleOpenAddProject
  const atLimit = field.multiSupported && projectIds.length >= BOT_MAX_BOUND_PROJECTS

  const handleStandalone = (): void => {
    field.setProjectIds([])
    setOpen(false)
  }

  const handleToggle = (nextProjectId: string): void => {
    onToggleProject(nextProjectId)
    if (!field.multiSupported) {
      setOpen(false)
    }
  }

  const handleAddProjectClick = (): void => {
    if (atLimit) {
      return
    }
    setOpen(false)
    onAddProject?.()
  }

  const handleManageProjectsClick = (): void => {
    setOpen(false)
    onManageProjects?.(selectedProjects[0]?.sourceRepoIds[0] ?? null)
  }

  return (
    <div className="flex min-w-0 items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {selectedProjects.map((project) => (
            <span
              key={project.id}
              className="inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-border bg-muted/50 pr-1 pl-2.5 text-xs font-medium text-foreground"
            >
              <BotProjectMark project={project} />
              <span className="truncate">{project.displayName}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`${t('bots.new.removeProject', 'Remove project')}: ${project.displayName}`}
                onClick={() => field.setProjectIds(projectIds.filter((id) => id !== project.id))}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <PopoverTrigger asChild>
            {selectedProjects.length === 0 ? (
              <button
                type="button"
                disabled={disabled}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-solid hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <Plus className="size-3.5" />
                <span>{t('bots.new.linkProject', 'Link to a project')}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={disabled || atLimit}
                aria-label={t('bots.new.addProject', 'Add project…')}
                title={t('bots.new.addProject', 'Add project…')}
                className="inline-flex size-7 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground transition-colors hover:border-solid hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <Plus className="size-3.5" />
              </button>
            )}
          </PopoverTrigger>
        </div>

        <PopoverContent
          align="start"
          tone="panel"
          wheelScroll
          className="flex max-h-(--radix-popover-content-available-height) w-72 max-w-(--radix-popover-content-available-width) flex-col"
        >
          {availableProjects.length === 0 ? (
            <div className="p-3 space-y-1 text-xs wrap-anywhere">
              <p className="font-medium">
                {t('bots.new.noProjectsOnHost', 'No projects on this host')}
              </p>
              <p className="text-muted-foreground">
                {t('bots.new.addOrStandalone', 'Add a project or leave this bot standalone.')}
              </p>
            </div>
          ) : null}
          <Command>
            {availableProjects.length > 0 ? (
              <CommandInput
                variant="picker"
                placeholder={t('bots.new.searchProjects', 'Search projects…')}
              />
            ) : null}
            <CommandList className="max-h-52">
              {availableProjects.length > 0 ? (
                <>
                  <CommandEmpty>
                    {t('bots.new.noProjectsMatch', 'No matching projects')}
                  </CommandEmpty>
                  <CommandGroup>
                    <CommandItem value="__standalone__" onSelect={handleStandalone}>
                      <span className="flex-1 truncate text-muted-foreground">
                        {t('bots.new.projectStandalone', 'None (standalone)')}
                      </span>
                      {selectedProjects.length === 0 ? (
                        <Check className="size-3.5 text-foreground" />
                      ) : null}
                    </CommandItem>
                    {availableProjects.map((project) => {
                      const selected = projectIds.includes(project.id)
                      // macOS may store the name as NFD; the composed keyword lets typed (NFC) accents match.
                      const composedName = composeQuickOpenText(project.displayName)
                      return (
                        <CommandItem
                          key={project.id}
                          value={`${project.displayName} ${project.id}`}
                          keywords={
                            composedName === project.displayName ? undefined : [composedName]
                          }
                          disabled={!selected && atLimit}
                          onSelect={() => handleToggle(project.id)}
                        >
                          <BotProjectMark project={project} />
                          <span className="flex-1 truncate">{project.displayName}</span>
                          {selected ? (
                            <Check className="size-3.5 shrink-0 text-foreground" />
                          ) : null}
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                </>
              ) : null}
            </CommandList>
            <div className="border-t border-border p-1">
              <button
                type="button"
                disabled={disabled || atLimit}
                onClick={handleAddProjectClick}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <Plus className="size-3.5 shrink-0" />
                <span>{t('bots.new.addProject', 'Add project…')}</span>
              </button>
              {onManageProjects ? (
                <button
                  type="button"
                  onClick={handleManageProjectsClick}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <Settings className="size-3.5 shrink-0" />
                  <span>{t('bots.new.manageProjects', 'Manage projects')}</span>
                </button>
              ) : null}
            </div>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
