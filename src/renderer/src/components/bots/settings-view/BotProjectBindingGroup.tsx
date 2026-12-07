import { FolderKanban, KeyRound } from 'lucide-react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { BotProjectMark } from '../BotProjectPicker'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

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
  const projects = useAppStore((state) => state.projects)
  const boundProject = projects.find((entry) => entry.id === bot.projectId) ?? null
  const missingProjectId = boundProject ? null : bot.projectId?.trim() || null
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
        detail={
          missingProjectId
            ? t('bots.settingsView.boundProjectMissingDetail', 'The bound project is unavailable.')
            : t(
                'bots.settingsView.boundProjectDetail',
                'Optional. Leave unset to keep this bot as a standalone folder bot.'
              )
        }
        wrapDetail
        wrapEnd="select"
        end={
          <Select
            value={boundProject?.id ?? missingProjectId ?? STANDALONE_VALUE}
            onValueChange={handleProjectChange}
          >
            <SelectTrigger size="xs" className="max-w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={STANDALONE_VALUE}>
                {t('bots.settingsView.standaloneBot', 'None (standalone)')}
              </SelectItem>
              {missingProjectId ? (
                <SelectItem value={missingProjectId} disabled>
                  {t('bots.settingsView.unavailableBoundProject', 'Unavailable project')}
                </SelectItem>
              ) : null}
              {projects.map((project) => (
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
    </SettingsInsetGroup>
  )
}
