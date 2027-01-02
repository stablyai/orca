// A bot's linked Folder Projects: each keeps its existing folder and shows the worker workspace that
// runs there. Unresolved links (a backup restored on another computer) offer relinking.
import { useContext, useMemo, useState } from 'react'
import { FolderKanban, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Bot } from '#shared/bot-types'
import {
  isFolderProject,
  resolveBotLinkedProjects,
  type BotLinkedProjectView
} from '#shared/bots/projects/bot-linked-projects'
import { composeQuickOpenText } from '#shared/quick-open/quick-open-path-search'
import type { Project } from '#shared/project/project-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBotHostProjects, BotProjectMark } from '../workspaces/BotProjectPicker'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from '../core/bot-presentation'
import { SettingsControlsOffContext, SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

type PickerProps = {
  projects: readonly Project[]
  busy: boolean
  label: string
  onPick: (projectId: string) => void
}

function UnlinkButton({
  label,
  disabled,
  onRemove
}: {
  label: string
  disabled: boolean
  onRemove: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  )
}

function FolderProjectPicker({ projects, busy, label, onPick }: PickerProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const select = (projectId: string): void => {
    setOpen(false)
    onPick(projectId)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs" disabled={busy || projects.length === 0}>
          <Plus />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        tone="panel"
        scrollable
        className="w-72 max-w-(--radix-popover-content-available-width)"
      >
        {projects.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {t(
              'bots.settingsView.noLinkedFolderProjects',
              'No registered Folder Projects are available on this computer.'
            )}
          </p>
        ) : (
          <Command>
            <CommandInput
              variant="picker"
              placeholder={t('bots.settingsView.searchFolderProjects', 'Search Folder Projects…')}
            />
            <CommandList className="max-h-56">
              <CommandEmpty>
                {t('bots.settingsView.noFolderProjectsMatch', 'No matching Folder Projects')}
              </CommandEmpty>
              <CommandGroup>
                {projects.map((project) => {
                  const composedName = composeQuickOpenText(project.displayName)
                  return (
                    <CommandItem
                      key={project.id}
                      value={`${project.displayName} ${project.id}`}
                      keywords={composedName === project.displayName ? undefined : [composedName]}
                      onSelect={() => select(project.id)}
                    >
                      <BotProjectMark project={project} />
                      <span className="flex-1 truncate">{project.displayName}</span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  )
}

function folderPathLines(project: BotLinkedProjectView): string {
  return project.folders.map((folder) => folder.path).join(' · ')
}

export function BotLinkedProjectsGroup({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const projects = useAppStoreKey('projects')
  const repos = useAppStoreKey('repos')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const hostProjects = useBotHostProjects(bot.hostId)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const catalog = useMemo(
    () => ({ projects, repos, projectHostSetups }),
    [projects, repos, projectHostSetups]
  )
  const views = useMemo(() => resolveBotLinkedProjects(bot, catalog, bot.hostId), [bot, catalog])
  const linkedIds = useMemo(
    () => new Set((bot.linkedProjects ?? []).map((entry) => entry.projectId)),
    [bot.linkedProjects]
  )
  const available = useMemo(
    () =>
      hostProjects.filter(
        (project) =>
          isFolderProject(project, repos) &&
          project.id !== bot.projectId &&
          !linkedIds.has(project.id)
      ),
    [bot.projectId, hostProjects, linkedIds, repos]
  )
  const availableFor = (view: BotLinkedProjectView): Project[] =>
    available.filter((project) => project.id !== view.projectId)

  const link = async (projectId: string, replacing?: string): Promise<void> => {
    setBusyKey(replacing ?? projectId)
    try {
      await callBotRpc(bot, 'bots.linkedProject.link', {
        botId: bot.id,
        project: projectId,
        ...(replacing ? { replace: replacing } : {})
      })
      toast.success(
        replacing
          ? t('bots.settingsView.folderProjectRelinked', 'Folder Project relinked')
          : t('bots.settingsView.folderProjectLinked', 'Folder Project linked')
      )
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      setBusyKey(null)
    }
  }

  const unlink = async (projectId: string): Promise<void> => {
    setBusyKey(projectId)
    try {
      await callBotRpc(bot, 'bots.linkedProject.unlink', { botId: bot.id, project: projectId })
      toast.success(
        t(
          'bots.settingsView.folderProjectUnlinked',
          'Folder Project unlinked. Its folder and files were left untouched.'
        )
      )
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <SettingsInsetGroup
      title={t('bots.settingsView.linkedProjects', 'Linked Folder Projects')}
      overflowVisible
      foot={t(
        'bots.settingsView.linkedProjectsFoot',
        'Linked Folder Projects keep their own folders, instructions and skills. Linking never makes a Git checkout or writes bot files into them.'
      )}
      action={
        <FolderProjectPicker
          projects={available}
          busy={busyKey !== null || controlsOff}
          label={t('bots.settingsView.linkFolderProject', 'Link project')}
          onPick={(projectId) => void link(projectId)}
        />
      }
    >
      {views.length === 0 ? (
        <SettingsInsetRow
          icon={<FolderKanban />}
          title={t('bots.settingsView.noLinkedProjects', 'No linked Folder Projects yet')}
          detail={t(
            'bots.settingsView.noLinkedProjectsDetail',
            'Link an existing Folder Project to pick it for a task from this bot’s Home Chat.'
          )}
          muted
        />
      ) : (
        views.map((view) => {
          const unresolved = view.status === 'unresolved'
          const savedPaths = view.savedFolders.map((folder) => folder.path).join(' · ')
          const detail = unresolved
            ? t(
                'bots.settingsView.unresolvedProjectDetail',
                'Unresolved on this computer. Relink it to an existing Folder Project first{{saved}}.',
                {
                  saved: savedPaths
                    ? t('bots.settingsView.savedFolders', ' (linked at {{paths}})', {
                        paths: savedPaths
                      })
                    : ''
                }
              )
            : folderPathLines(view) ||
              t(
                'bots.settingsView.noResolvedFolders',
                'No folders are registered for this project on this computer.'
              )
          return (
            <SettingsInsetRow
              key={view.projectId}
              icon={<FolderKanban />}
              title={view.displayName}
              detail={detail}
              wrapDetail
              wrapEnd="button"
              end={
                <>
                  {unresolved ? (
                    <FolderProjectPicker
                      projects={availableFor(view)}
                      busy={busyKey !== null || controlsOff}
                      label={t('bots.settingsView.relinkFolderProject', 'Relink')}
                      onPick={(projectId) => void link(projectId, view.projectId)}
                    />
                  ) : null}
                  <UnlinkButton
                    label={t('bots.settingsView.unlinkFolderProject', 'Unlink project')}
                    disabled={busyKey !== null || controlsOff}
                    onRemove={() => void unlink(view.projectId)}
                  />
                </>
              }
            />
          )
        })
      )}
    </SettingsInsetGroup>
  )
}
