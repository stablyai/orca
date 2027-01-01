import { useContext, useMemo } from 'react'
import { FolderKanban, KeyRound } from 'lucide-react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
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
  const boundProjectId = bot.projectId ? bot.projectId : null
  const boundProject = boundProjectId
    ? (catalog.projects.find((entry) => entry.id === boundProjectId) ?? null)
    : null
  const ready = catalog.status === 'ready'
  const unknownProject = t(
    'auto.components.automations.AutomationsPage.13118faadf',
    'Unknown project'
  )
  // Before the host answers, keep showing the name the store already has for the binding.
  const bindingLabel =
    boundProjectId === null
      ? null
      : ready
        ? boundProject
          ? null
          : unknownProject
        : (storeProjects.find((entry) => entry.id === boundProjectId)?.displayName ??
          boundProject?.displayName ??
          boundProjectId)
  const disabled = controlsOff || !ready
  const selectableProjects = useMemo(
    () =>
      catalog.projects
        .filter((entry) => ready || entry.id !== boundProjectId)
        .sort((left, right) => left.displayName.localeCompare(right.displayName)),
    [boundProjectId, catalog.projects, ready]
  )
  const declaredSecrets = boundProject?.config?.secretDeclarations ?? []
  const grantedSet = new Set(bot.projectSecretGrants ?? [])

  const handleProjectChange = (value: string): void => {
    if (disabled || value === boundProjectId) {
      return
    }
    if (value === STANDALONE_VALUE) {
      void update({ projectId: null, projectSecretGrants: [] })
      return
    }
    // Only offer projects the host's own catalog knows; a stale or foreign id must not be saved.
    if (!selectableProjects.some((project) => project.id === value)) {
      return
    }
    // Reset secret grants when switching projects so secrets never carry over implicitly.
    void update({ projectId: value, projectSecretGrants: [] })
  }

  const handleToggleSecretGrant = (name: string): void => {
    if (disabled) {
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
              {bindingLabel !== null && boundProjectId !== null ? (
                <SelectItem value={boundProjectId} disabled>
                  {bindingLabel}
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
