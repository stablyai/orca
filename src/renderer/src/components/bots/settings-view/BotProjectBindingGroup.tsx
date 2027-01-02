import { useContext, useMemo, useState } from 'react'
import { FolderKanban, KeyRound } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import { getHostRepo, getReposById } from '#shared/project/catalog/project-compatibility-merge'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { useBotWorkSaves } from '@/lib/bot-catalog'
import { botWorkSaveKey, readBotWorkSaves } from '@/lib/bot-catalog-snapshot'
import { useTranslate } from '@/i18n/use-translate'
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
import { botHostProject, BotProjectMark } from '../workspaces/BotProjectPicker'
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
  const [open, setOpen] = useState(false)
  const saveKey = botWorkSaveKey(bot, 'project')
  const saving = useBotWorkSaves().has(saveKey)
  if (saving && open) {
    setOpen(false)
  }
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
  const stored = !ready && storeProjects.find((entry) => entry.id === boundProjectId)
  const missingProjectLabel = ready
    ? t('auto.components.automations.AutomationsPage.13118faadf', 'Unknown project')
    : stored
      ? botHostProject(stored, getReposById(repos), bot.hostId).displayName
      : boundProjectId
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
  const declaredSecrets = boundProject?.config?.secretDeclarations ?? []
  const grantedSet = new Set(bot.projectSecretGrants ?? [])

  const handleProjectChange = (value: string): void => {
    if (controlsOff || readBotWorkSaves().has(saveKey) || value === boundProjectId) {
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
    if (controlsOff || !ready || !boundProject || readBotWorkSaves().has(saveKey)) {
      return
    }
    const next = grantedSet.has(name)
      ? [...grantedSet].filter((entry) => entry !== name)
      : [...grantedSet, name]
    void update({ projectId: boundProject.id, projectSecretGrants: next })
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
        wrapEnd="select"
        end={
          <Select
            open={open && !saving}
            onOpenChange={(next) => setOpen(next && !saving)}
            value={boundProjectId ?? STANDALONE_VALUE}
            onValueChange={handleProjectChange}
            disabled={disabled}
          >
            <SelectTrigger
              aria-disabled={saving}
              aria-label={t('bots.settingsView.project', 'Project')}
              onKeyDown={(event) => {
                if (saving && event.key.length === 1) {
                  event.preventDefault()
                }
              }}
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
                    <BotProjectMark hostId={bot.hostId} project={project} />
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
                  aria-disabled={saving}
                  pending={saving ? 'saving' : undefined}
                  onCheckedChange={() => handleToggleSecretGrant(decl.name)}
                />
              }
            />
          ))
        : null}
    </>
  )
}
