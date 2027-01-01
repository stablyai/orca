import { useContext, useMemo, useState } from 'react'
import { FolderKanban, KeyRound } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotWorkSaves } from '@/lib/bot-catalog'
import { botWorkSaveKey, readBotWorkSaves } from '@/lib/bot-catalog-snapshot'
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
import { SettingsControlsOffContext, SettingsInsetRow } from './BotSettingsRows'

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
  const declaredSecrets = boundProject?.config?.secretDeclarations ?? []
  const grantedSet = new Set(bot.projectSecretGrants ?? [])

  const save = (updates: BotUpdateParams['updates']): void => {
    if (!controlsOff && !readBotWorkSaves().has(saveKey)) {
      void update(updates)
    }
  }

  const handleProjectChange = (value: string): void => {
    // Reset secret grants when switching projects so secrets never carry over implicitly.
    save({ projectId: value === STANDALONE_VALUE ? null : value, projectSecretGrants: [] })
  }

  const handleToggleSecretGrant = (name: string): void => {
    if (!boundProject) {
      return
    }
    const next = grantedSet.has(name)
      ? [...grantedSet].filter((entry) => entry !== name)
      : [...grantedSet, name]
    save({ projectId: boundProject.id, projectSecretGrants: next })
  }

  return (
    <>
      <SettingsInsetRow
        icon={<FolderKanban />}
        title={t('bots.settingsView.project', 'Project')}
        wrapEnd="select"
        end={
          <Select
            disabled={controlsOff}
            open={open && !saving}
            onOpenChange={(next) => setOpen(next && !saving)}
            value={boundProject ? boundProject.id : STANDALONE_VALUE}
            onValueChange={handleProjectChange}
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
                  disabled={controlsOff}
                  aria-disabled={saving}
                  pending={saving ? 'saving' : undefined}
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
