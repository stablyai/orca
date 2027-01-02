import { useContext, useMemo } from 'react'
import { FolderKanban, KeyRound } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import { getHostRepo, getReposById } from '#shared/project/catalog/project-compatibility-merge'
import { getProjectSetupExecutionSurface } from '#shared/project/grouping/project-grouping-settings'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { useTranslate } from '@/i18n/use-translate'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { BotProjectMark } from '../workspaces/BotProjectPicker'
import { SettingsControlsOffContext, SettingsInsetRow } from './BotSettingsRows'
import { useBotHostProjectCatalog } from './use-bot-host-project-catalog'
import { useSharedBotProjects } from './use-shared-bot-projects'

type BotProjectBindingGroupProps = {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}

const STANDALONE_VALUE = '__standalone__'

export function BotProjectBindingGroup({
  bot,
  update
}: BotProjectBindingGroupProps): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const shared = useSharedBotProjects(bot)
  // Choices and binding metadata come from the bot's own host: a twin project on this computer
  // can share the id with a different name and different secret declarations.
  const catalog = useBotHostProjectCatalog(bot.hostId, shared === null)
  const storeProjects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')
  // A project row carries its first repo's name, which can belong to another host's checkout.
  const hostProjects = useMemo(() => {
    const reposById = getReposById(repos)
    return catalog.projects.map((project) => ({
      ...project,
      displayName: getHostRepo(project, reposById, bot.hostId)?.displayName ?? project.displayName
    }))
  }, [bot.hostId, catalog.projects, repos])
  const boundProjectId = bot.projectId ? bot.projectId : null
  const boundProject = boundProjectId
    ? ((shared?.projects ?? hostProjects).find((entry) => entry.id === boundProjectId) ?? null)
    : null
  const ready = (shared?.state ?? catalog.status) === 'ready'
  // Until the host has answered once, show the name the store already has for the binding.
  const missingProjectLabel = ready
    ? t('auto.components.automations.AutomationsPage.13118faadf', 'Unknown project')
    : (storeProjects.find((entry) => entry.id === boundProjectId)?.displayName ?? boundProjectId)
  // Not while loading: the controls would flash dimmed each time the page opens.
  const disabled = controlsOff || (shared === null && catalog.status === 'unavailable')
  const selectableProjects = useMemo(
    () =>
      shared?.projects ??
      hostProjects
        .filter((project) => {
          if (project.id === boundProjectId) {
            return true
          }
          // The host also lists projects whose repos have moved away.
          const hostIds = getProjectHostIds(project, projectHostSetups, repos)
          // This computer's Orca also stores the projects on its SSH hosts.
          return (
            hostIds.has(bot.hostId) ||
            (bot.hostId === LOCAL_EXECUTION_HOST_ID &&
              [...hostIds].some((hostId) => parseExecutionHostId(hostId)?.kind === 'ssh'))
          )
        })
        .sort((left, right) => compareDisplayName(left.displayName, right.displayName)),
    [bot.hostId, boundProjectId, hostProjects, projectHostSetups, repos, shared?.projects]
  )
  // Shared bot choices omit the owner's paths. A matching id in the viewer's store is unrelated.
  const pathProject = shared === null && ready ? boundProject : null
  const projectPaths = useMemo(() => {
    if (!pathProject) {
      return []
    }
    const { setups } = getProjectHostSetupProjectionFromState({
      repos,
      projects: storeProjects,
      projectHostSetups
    })
    const paths = new Set<string>()
    for (const setup of setups) {
      if (
        setup.projectId === pathProject.id &&
        // A paired host can also own a checkout on a nested SSH target.
        setup.hostId === bot.hostId &&
        getProjectSetupExecutionSurface(setup) === bot.hostId &&
        setup.setupState === 'ready' &&
        setup.path
      ) {
        paths.add(setup.path)
      }
    }
    return [...paths]
  }, [pathProject, bot.hostId, repos, storeProjects, projectHostSetups])
  const declaredSecrets = boundProject?.config?.secretDeclarations ?? []
  const grantedSet = new Set(bot.projectSecretGrants ?? [])

  const handleProjectChange = (value: string): void => {
    if (controlsOff || value === boundProjectId) {
      return
    }
    if (value === STANDALONE_VALUE) {
      void update({ projectId: null, projectSecretGrants: [] })
      return
    }
    // Only offer projects the host's own catalog knows; a stale or foreign id must not be saved.
    if (!ready || !selectableProjects.some((project) => project.id === value)) {
      return
    }
    // Reset secret grants when switching projects so secrets never carry over implicitly.
    void update({ projectId: value, projectSecretGrants: [] })
  }

  const handleToggleSecretGrant = (name: string): void => {
    if (controlsOff || !ready) {
      return
    }
    const next = grantedSet.has(name)
      ? [...grantedSet].filter((entry) => entry !== name)
      : [...grantedSet, name]
    void update({ projectSecretGrants: next })
  }

  // Never "None" for a project not read yet.
  if (shared && shared.state !== 'ready') {
    const failed = shared.state === 'failed'
    return (
      <SettingsInsetRow
        icon={<FolderKanban />}
        title={t('bots.settingsView.project', 'Project')}
        detail={
          failed
            ? t('settings.bots.skills.projectsFailed', 'Couldn’t load this host’s projects.')
            : t('settings.bots.skills.loadingProjects', 'Loading projects…')
        }
        end={
          failed ? (
            <Button variant="outline" size="xs" onClick={shared.retry}>
              {t('settings.bots.retry', 'Retry')}
            </Button>
          ) : null
        }
      />
    )
  }

  return (
    <>
      <SettingsInsetRow
        icon={<FolderKanban />}
        title={t('bots.settingsView.project', 'Project')}
        detail={
          projectPaths.length > 0
            ? projectPaths.map((path) => (
                <span
                  key={path}
                  className="block select-text whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {path}
                </span>
              ))
            : null
        }
        wrapDetail
        wrapEnd="select"
        end={
          <Select
            value={boundProjectId ?? STANDALONE_VALUE}
            onValueChange={handleProjectChange}
            disabled={disabled}
          >
            <SelectTrigger
              aria-label={t('bots.settingsView.project', 'Project')}
              size="xs"
              className="max-w-40"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {boundProjectId !== null && boundProject === null ? (
                <SelectItem value={boundProjectId} disabled>
                  {missingProjectLabel}
                </SelectItem>
              ) : null}
              <SelectItem value={STANDALONE_VALUE}>
                {t('bots.settingsView.standaloneBot', 'None (standalone)')}
              </SelectItem>
              {selectableProjects.map((project) => (
                <SelectItem key={project.id} value={project.id} textValue={project.displayName}>
                  <span className="inline-flex items-center gap-2">
                    <BotProjectMark project={project} />
                    <span className="truncate">{project.displayName}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {boundProject && declaredSecrets.length > 0
        ? declaredSecrets.map((decl) => (
            <SettingsInsetRow
              key={decl.name}
              icon={<KeyRound />}
              title={decl.name}
              detail={
                decl.description ??
                t(
                  'bots.settingsView.secretGrantDetail',
                  'Allow this bot to use this project secret during owner-approved runs.'
                )
              }
              end={
                <Switch
                  size="compact"
                  checked={grantedSet.has(decl.name)}
                  aria-label={decl.name}
                  disabled={disabled}
                  onCheckedChange={() => handleToggleSecretGrant(decl.name)}
                />
              }
            />
          ))
        : null}
    </>
  )
}
