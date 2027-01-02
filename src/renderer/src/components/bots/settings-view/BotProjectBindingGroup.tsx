import { useContext, useMemo } from 'react'
import { Bot as BotIcon, FolderKanban, KeyRound } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import { getHostRepo, getReposById } from '#shared/project/catalog/project-compatibility-merge'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import type { Bot } from '#shared/bot-types'
import { BOTS_PROJECT_OWNED_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { isProjectOwnedBot } from '#shared/bots/workspaces/project-bot'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { useHostBots } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { BotProjectMark } from '../workspaces/BotProjectPicker'
import { SettingsControlsOffContext, SettingsInsetRow } from './BotSettingsRows'
import { useBotHostProjectCatalog } from './use-bot-host-project-catalog'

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
  // Choices and binding metadata come from the bot's own host: a twin project on this computer
  // can share the id with a different name and different secret declarations.
  const catalog = useBotHostProjectCatalog(bot.hostId)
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
    ? (hostProjects.find((entry) => entry.id === boundProjectId) ?? null)
    : null
  const ready = catalog.status === 'ready'
  // Until the host has answered once, show the name the store already has for the binding.
  const missingProjectLabel = ready
    ? t('auto.components.automations.AutomationsPage.13118faadf', 'Unknown project')
    : (storeProjects.find((entry) => entry.id === boundProjectId)?.displayName ?? boundProjectId)
  // Not while loading: the controls would flash dimmed each time the page opens.
  const disabled = controlsOff || catalog.status === 'unavailable'
  const selectableProjects = useMemo(
    () =>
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
    [bot.hostId, boundProjectId, hostProjects, projectHostSetups, repos]
  )
  const supportsProjectOwned = useBotHostHas(bot.hostId, BOTS_PROJECT_OWNED_RUNTIME_CAPABILITY)
  const hostBots = useHostBots(bot.hostId, Boolean(boundProject && supportsProjectOwned))
  const otherProjectBot = boundProject
    ? (hostBots.find(
        (entry) =>
          entry.id !== bot.id && isProjectOwnedBot(entry) && entry.projectId === boundProject.id
      ) ?? null)
    : null
  const declaredSecrets = boundProject?.config?.secretDeclarations ?? []
  const grantedSet = new Set(bot.projectSecretGrants ?? [])

  const handleProjectChange = (value: string): void => {
    if (controlsOff || !ready || value === boundProjectId) {
      return
    }
    if (value === STANDALONE_VALUE) {
      void update({
        projectId: null,
        projectSecretGrants: [],
        ...(supportsProjectOwned ? { projectOwned: false } : {})
      })
      return
    }
    // Only offer projects the host's own catalog knows; a stale or foreign id must not be saved.
    if (!selectableProjects.some((project) => project.id === value)) {
      return
    }
    // Reset secret grants and Project Bot ownership when switching projects so secrets never carry over implicitly.
    void update({
      projectId: value,
      projectSecretGrants: [],
      ...(supportsProjectOwned ? { projectOwned: false } : {})
    })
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

  return (
    <>
      <SettingsInsetRow
        icon={<FolderKanban />}
        title={t('bots.settingsView.project', 'Project')}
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
      {boundProject && supportsProjectOwned ? (
        <SettingsInsetRow
          icon={<BotIcon />}
          title={t('bots.settingsView.projectOwned', 'Project Bot')}
          detail={
            otherProjectBot
              ? t(
                  'bots.settingsView.projectOwnedConflict',
                  '{{bot}} is already the Project Bot for {{project}}.',
                  { bot: otherProjectBot.name, project: boundProject.displayName }
                )
              : t(
                  'bots.settingsView.projectOwnedDetail',
                  'Act as the Project Bot for {{project}} in Projects, with unified Files, Diff, and Items panels.',
                  { project: boundProject.displayName }
                )
          }
          wrapDetail
          end={
            <Switch
              size="compact"
              checked={Boolean(bot.projectOwned)}
              disabled={disabled || (!bot.projectOwned && otherProjectBot !== null)}
              aria-label={t('bots.settingsView.projectOwned', 'Project Bot')}
              onCheckedChange={(checked) => {
                if (controlsOff || !ready) {
                  return
                }
                void update({ projectOwned: checked })
              }}
            />
          }
        />
      ) : null}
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
