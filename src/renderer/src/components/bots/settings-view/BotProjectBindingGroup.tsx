import { FolderKanban, KeyRound } from 'lucide-react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { BotProjectMark } from '../BotProjectPicker'
import { SettingsInsetGroup, SettingsSelectTrigger, SettingsInsetRow } from './BotSettingsRows'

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
  const boundProject = projects.find((entry) => entry.id === bot.projectId) ?? null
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
    <SettingsInsetGroup title={t('bots.settingsView.project', 'Project')}>
      <SettingsInsetRow
        icon={boundProject ? <BotProjectMark project={boundProject} /> : <FolderKanban />}
        title={t('bots.settingsView.boundProject', 'Bound project')}
        detail={t(
          'bots.settingsView.boundProjectDetail',
          'Optional. Leave unset to keep this bot as a standalone folder bot.'
        )}
        wrapDetail
        wrapEnd="select"
        end={
          <Select
            value={boundProject ? boundProject.id : STANDALONE_VALUE}
            onValueChange={handleProjectChange}
          >
            <SettingsSelectTrigger label={t('bots.settingsView.boundProject', 'Bound project')} />
            <SelectContent>
              <SelectItem value={STANDALONE_VALUE}>
                {t('bots.settingsView.standaloneBot', 'None (standalone)')}
              </SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id} textValue={project.displayName}>
                  <span className="inline-flex max-w-full min-w-0 items-center gap-2 align-middle">
                    <BotProjectMark project={project} />
                    <span className="truncate" title={project.displayName}>
                      {project.displayName}
                    </span>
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
              wrapDetail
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
    </SettingsInsetGroup>
  )
}
