import { Suspense, useCallback, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Check, ChevronDown, Folder, Plus, Settings, X } from 'lucide-react'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { BOTS_PROJECT_BINDING_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { Project } from '../../../../shared/project/project-types'
import { getProjectHostIds } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import { composeQuickOpenText } from '../../../../shared/quick-open/quick-open-path-search'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { RepoMark, type RepoMarkRepo } from '@/components/repo/RepoMark'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
  const fieldId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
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

  const standalone = t('bots.new.projectStandalone', 'None (standalone)')
  const remove = t('bots.new.removeProject', 'Remove project')
  return (
    <div className="space-y-1">
      <Label variant="settings" id={`${fieldId}-label`} htmlFor={fieldId}>
        {t('bots.settingsView.project', 'Project')}
        <span className="font-normal">{t('bots.handToBot.optional', '(optional)')}</span>
      </Label>
      <div className="flex items-center gap-1">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              ref={triggerRef}
              id={fieldId}
              aria-labelledby={`${fieldId}-label ${fieldId}-value`}
              type="button"
              variant="outline"
              disabled={disabled}
              className="min-w-0 flex-1 justify-start"
            >
              {selectedProject ? (
                <>
                  <BotProjectMark project={selectedProject} />
                  <span id={`${fieldId}-value`} className="truncate">
                    {selectedProject.displayName}
                  </span>
                </>
              ) : (
                <>
                  <Folder aria-hidden className="text-muted-foreground" />
                  <span id={`${fieldId}-value`} className="truncate text-muted-foreground">
                    {t('bots.new.linkProject', 'Link to a project')}
                  </span>
                </>
              )}
              <ChevronDown aria-hidden className="ml-auto size-3.5 text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            tone="panel"
            collisionPadding={12}
            wheelScroll
            className="flex max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] flex-col"
          >
            {availableProjects.length > 0 ? (
              <Command surface="menu" className="h-auto min-h-0">
                <CommandInput
                  variant="picker"
                  wrapperClassName="shrink-0"
                  placeholder={t('bots.new.searchProjects', 'Search projects…')}
                />
                <CommandList className="max-h-50 min-h-0 scroll-py-1">
                  <CommandEmpty>
                    {t('bots.new.noProjectsMatch', 'No matching projects')}
                  </CommandEmpty>
                  <CommandGroup>
                    <CommandItem
                      selection="menu"
                      value="__standalone__"
                      keywords={[standalone]}
                      onSelect={() => handleSelect(null)}
                    >
                      <span className="flex-1 truncate text-muted-foreground">{standalone}</span>
                      {!selectedProject ? <Check className="size-3.5 text-foreground" /> : null}
                    </CommandItem>
                    {availableProjects.map((project) => {
                      // macOS may store the name as NFD; the composed keyword lets typed (NFC) accents match.
                      const composedName = composeQuickOpenText(project.displayName)
                      return (
                        <CommandItem
                          key={project.id}
                          selection="menu"
                          value={`${project.displayName} ${project.id}`}
                          keywords={
                            composedName === project.displayName ? undefined : [composedName]
                          }
                          onSelect={() => handleSelect(project.id)}
                        >
                          <BotProjectMark project={project} />
                          <span className="flex-1 truncate">{project.displayName}</span>
                          {selectedProject?.id === project.id ? (
                            <Check className="size-3.5 shrink-0 text-foreground" />
                          ) : null}
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                </CommandList>
              </Command>
            ) : null}
            {availableProjects.length > 0 ? <Separator /> : null}
            <div className="shrink-0 p-1">
              <Button
                type="button"
                variant="ghost-inset"
                size="sm"
                onClick={handleAddProjectClick}
                className="h-auto min-h-8 w-full justify-start whitespace-normal text-left"
              >
                <Plus className="size-3.5" />
                {t('bots.new.addProject', 'Add project…')}
              </Button>
              {onManageProjects ? (
                <Button
                  type="button"
                  variant="ghost-inset"
                  size="sm"
                  onClick={handleManageProjectsClick}
                  className="h-auto min-h-8 w-full justify-start whitespace-normal text-left"
                >
                  <Settings className="size-3.5" />
                  {t('bots.new.manageProjects', 'Manage projects')}
                </Button>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
        {selectedProject ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-sm"
                disabled={disabled}
                aria-label={remove}
                onClick={() => {
                  onChange(null)
                  triggerRef.current?.focus()
                }}
              >
                <X aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{remove}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </div>
  )
}
