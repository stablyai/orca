import { FileText, FolderKanban, KeyRound } from 'lucide-react'
import { BOTS_PROJECT_AGENTS_MD_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { useBotHostHas } from '@/lib/bot-host-status'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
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
  const supportsAgentsMd = useBotHostHas(bot.hostId, BOTS_PROJECT_AGENTS_MD_RUNTIME_CAPABILITY)
  const agentsLabel = t('bots.settingsView.loadProjectAgentsMd', 'Load project AGENTS.md')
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
            <SelectTrigger size="xs" className="max-w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={STANDALONE_VALUE}>
                {t('bots.settingsView.standaloneBot', 'None (standalone)')}
              </SelectItem>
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
      {boundProject && supportsAgentsMd && !bot.shareViewer ? (
        <SettingsInsetRow
          icon={<FileText />}
          title={agentsLabel}
          detail={t(
            'bots.settingsView.loadProjectAgentsMdDetail',
            'New Home Chats use the root file of a single trusted local repository. A configured instructions path takes priority.'
          )}
          wrapDetail
          end={
            <Switch
              size="compact"
              checked={bot.loadProjectAgentsMd === true}
              aria-label={agentsLabel}
              onCheckedChange={(checked) => void update({ loadProjectAgentsMd: checked })}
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
                  onCheckedChange={() => handleToggleSecretGrant(decl.name)}
                />
              }
            />
          ))
        : null}
    </SettingsInsetGroup>
  )
}
