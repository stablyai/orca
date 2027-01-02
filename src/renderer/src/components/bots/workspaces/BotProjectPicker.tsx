import { Suspense, useCallback, useMemo, useState, type RefObject } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Check, Plus, Settings, X } from 'lucide-react'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { BOTS_PROJECT_BINDING_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Project } from '../../../../../shared/project/project-types'
import { getProjectHostIds } from '../../../../../shared/project/catalog/project-compatibility-host-merge'
import { getHostRepo, getReposById } from '#shared/project/catalog/project-compatibility-merge'
import { composeQuickOpenText } from '../../../../../shared/quick-open/quick-open-path-search'
import { compareDisplayName } from '#shared/worktree/display-name-order'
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

function useBotHostedAddProject(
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

type NewBotProjectField = ReturnType<typeof useNewBotProjectField>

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

/** The checkout a paired computer lists for the project; other hosts keep their usual lookup. */
function botHostRepo(
  project: Pick<Project, 'sourceRepoIds'>,
  reposById: ReadonlyMap<string, readonly Repo[]>,
  hostId: ExecutionHostId
): Repo | null {
  return parseExecutionHostId(hostId)?.kind === 'runtime'
    ? getHostRepo(project, reposById, hostId)
    : null
}

export function botHostProject(
  project: Project,
  reposById: ReadonlyMap<string, readonly Repo[]>,
  hostId: ExecutionHostId
): Project {
  const name = project.isStandalone
    ? undefined
    : botHostRepo(project, reposById, hostId)?.displayName
  return name && name !== project.displayName ? { ...project, displayName: name } : project
}

/** Projects available on `hostId`, sorted by display name. */
export function useBotHostProjects(hostId: ExecutionHostId): Project[] {
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')

  return useMemo(() => {
    const reposById = getReposById(repos)
    return projects
      .filter((project) => getProjectHostIds(project, projectHostSetups, repos).has(hostId))
      .map((project) => botHostProject(project, reposById, hostId))
      .sort((left, right) => compareDisplayName(left.displayName, right.displayName))
  }, [hostId, projectHostSetups, projects, repos])
}

function useBotProjectSelection(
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
  const [selected, setSelected] = useState<string | null>(initialProjectId ?? null)
  const [userEdited, setUserEdited] = useState(false)
  const hostProjects = useBotHostProjects(hostId)
  const projectId =
    supported && selected && hostProjects.some((project) => project.id === selected)
      ? selected
      : undefined
  const initialAvailable = Boolean(
    supported && initialProjectId && hostProjects.some((project) => project.id === initialProjectId)
  )
  const setProjectId = useCallback((next: string | null): void => {
    setUserEdited(true)
    setSelected(next)
  }, [])
  const selectAddedRepo = useCallback(
    (repoId: string): void => {
      const state = useAppStore.getState()
      const nextProjectId =
        state.projectHostSetups.find((setup) => setup.repoId === repoId)?.projectId ??
        state.projects.find((project) => project.sourceRepoIds.includes(repoId))?.id ??
        null
      if (nextProjectId) {
        setProjectId(nextProjectId)
      }
    },
    [setProjectId]
  )
  const reset = useCallback((): void => {
    setUserEdited(false)
    setSelected(initialProjectId ?? null)
  }, [initialProjectId])

  return {
    supported,
    projectId,
    dirty:
      userEdited && (projectId ?? null) !== (initialAvailable ? (initialProjectId ?? null) : null),
    setProjectId,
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

export function BotProjectMark({
  project,
  hostId
}: {
  project: Pick<Project, 'id' | 'displayName' | 'badgeColor'> & Partial<Project>
  hostId: ExecutionHostId
}): React.JSX.Element {
  const repos = useAppStoreKey('repos')
  const sourceRepoIds = project.sourceRepoIds ?? []
  const primaryRepo =
    botHostRepo({ sourceRepoIds }, getReposById(repos), hostId) ??
    repos.find((repo) => sourceRepoIds.includes(repo.id)) ??
    (project.members
      ? repos.find((repo) => project.members?.some((member) => member.repoId === repo.id))
      : undefined)
  const markRepo: RepoMarkRepo = primaryRepo ?? {
    id: project.id,
    displayName: project.displayName,
    badgeColor: project.badgeColor,
    repoIcon: project.repoIcon ?? null,
    addedAt: project.createdAt ?? 0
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
  const value = field.projectId ?? null
  const onChange = field.setProjectId
  const onAddProject = field.addProject.handleOpenAddProject
  const selectedProject = value
    ? (availableProjects.find((project) => project.id === value) ?? null)
    : null

  const handleSelect = (nextProjectId: string | null): void => {
    onChange(nextProjectId)
    setOpen(false)
  }

  const handleAddProjectClick = (): void => {
    setOpen(false)
    onAddProject?.()
  }

  const handleManageProjectsClick = (): void => {
    setOpen(false)
    onManageProjects?.(selectedProject?.sourceRepoIds[0] ?? null)
  }

  return (
    <div className="flex min-w-0 items-center">
      <Popover open={open} onOpenChange={setOpen}>
        {selectedProject ? (
          <span className="inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-border bg-muted/50 pr-1 pl-2.5 text-xs font-medium text-foreground">
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={disabled}
                className="inline-flex min-w-0 items-center gap-1.5 truncate rounded-sm outline-offset-2 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <BotProjectMark hostId={hostId} project={selectedProject} />
                <span className="truncate">{selectedProject.displayName}</span>
              </button>
            </PopoverTrigger>
            <button
              type="button"
              disabled={disabled}
              aria-label={t('bots.new.removeProject', 'Remove project')}
              onClick={() => onChange(null)}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            >
              <X className="size-3" />
            </button>
          </span>
        ) : (
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-solid hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            >
              <Plus className="size-3.5" />
              <span>{t('bots.new.linkProject', 'Link to a project')}</span>
            </button>
          </PopoverTrigger>
        )}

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
                    <CommandItem value="__standalone__" onSelect={() => handleSelect(null)}>
                      <span className="flex-1 truncate text-muted-foreground">
                        {t('bots.new.projectStandalone', 'None (standalone)')}
                      </span>
                      {!selectedProject ? <Check className="size-3.5 text-foreground" /> : null}
                    </CommandItem>
                    {availableProjects.map((project) => {
                      // macOS may store the name as NFD; the composed keyword lets typed (NFC) accents match.
                      const composedName = composeQuickOpenText(project.displayName)
                      return (
                        <CommandItem
                          key={project.id}
                          value={`${project.displayName} ${project.id}`}
                          keywords={
                            composedName === project.displayName ? undefined : [composedName]
                          }
                          onSelect={() => handleSelect(project.id)}
                        >
                          <BotProjectMark hostId={hostId} project={project} />
                          <span className="flex-1 truncate">{project.displayName}</span>
                          {selectedProject?.id === project.id ? (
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
                onClick={handleAddProjectClick}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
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
