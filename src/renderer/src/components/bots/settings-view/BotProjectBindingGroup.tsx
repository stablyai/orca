import { useMemo } from 'react'
import { FolderKanban, KeyRound } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import { getProjectSetupExecutionSurface } from '#shared/project/grouping/project-grouping-settings'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { BotProjectMark } from '../workspaces/BotProjectPicker'
import { SettingsInsetRow } from './BotSettingsRows'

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
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')
  const linkableProjects = useMemo(
    () =>
      projects.filter((project) => {
        if (project.id === bot.projectId) {
          return true
        }
        const hostIds = getProjectHostIds(project, projectHostSetups, repos)
        // This computer's Orca also stores the projects on its SSH hosts.
        return (
          hostIds.has(bot.hostId) ||
          (bot.hostId === LOCAL_EXECUTION_HOST_ID &&
            [...hostIds].some((hostId) => parseExecutionHostId(hostId)?.kind === 'ssh'))
        )
      }),
    [bot.hostId, bot.projectId, projectHostSetups, projects, repos]
  )
  const boundProject = projects.find((entry) => entry.id === bot.projectId) ?? null
  const projectPaths = useMemo(() => {
    if (!boundProject) {
      return []
    }
    const { setups } = getProjectHostSetupProjectionFromState({
      repos,
      projects,
      projectHostSetups
    })
    const paths = new Set<string>()
    for (const setup of setups) {
      if (
        setup.projectId === boundProject.id &&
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
  }, [boundProject, bot.hostId, repos, projects, projectHostSetups])
  const declaredSecrets = boundProject?.config?.secretDeclarations ?? []
  const grantedSet = new Set(bot.projectSecretGrants ?? [])

  const handleProjectChange = (value: string): void => {
    if (value === STANDALONE_VALUE) {
      void update({ projectId: null, projectSecretGrants: [] })
      return
    }
    // Reset secret grants when switching projects so secrets never carry over implicitly.
    void update({ projectId: value, projectSecretGrants: [] })
  }

  const handleToggleSecretGrant = (name: string): void => {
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
            value={boundProject ? boundProject.id : STANDALONE_VALUE}
            onValueChange={handleProjectChange}
          >
            <SelectTrigger
              aria-label={t('bots.settingsView.project', 'Project')}
              size="xs"
              className="max-w-40"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={STANDALONE_VALUE}>
                {t('bots.settingsView.standaloneBot', 'None (standalone)')}
              </SelectItem>
              {linkableProjects.map((project) => (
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
                  onCheckedChange={() => handleToggleSecretGrant(decl.name)}
                />
              }
            />
          ))
        : null}
    </>
  )
}
