import { FileText, FolderKanban, KeyRound } from 'lucide-react'
import { BOTS_PROJECT_AGENTS_MD_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { useBotHostHas } from '@/lib/bot-host-status'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  agentsMdBinding,
  matchesAgentsMdBinding
} from '../../../../../shared/bots/bot-project-agents-md'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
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
  const repo = useAppStoreFields(['repos', 'projectHostSetups'], ({ repos, projectHostSetups }) => {
    if (!boundProject || !supportsAgentsMd) {
      return undefined
    }
    const ids = new Set(boundProject.sourceRepoIds)
    for (const member of boundProject.members ?? []) {
      if (member.repoId) {
        ids.add(member.repoId)
      }
    }
    for (const setup of projectHostSetups) {
      if (setup.projectId === boundProject.id) {
        ids.add(setup.repoId)
      }
    }
    const candidates = repos.filter(
      (row) => ids.has(row.id) && getRepoExecutionHostId(row) === bot.hostId
    )
    return ids.size === 1 && candidates.length === 1 ? candidates[0] : undefined
  })
  const binding = boundProject && repo ? agentsMdBinding(boundProject.id, repo) : undefined
  const granted = matchesAgentsMdBinding(bot.loadProjectAgentsMd, binding)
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
              checked={binding ? granted : !!bot.loadProjectAgentsMd}
              disabled={!binding && !bot.loadProjectAgentsMd}
              aria-label={agentsLabel}
              onCheckedChange={(checked) => {
                if (!checked || binding) {
                  void update({ loadProjectAgentsMd: checked ? binding : false })
                }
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
                  onCheckedChange={() => handleToggleSecretGrant(decl.name)}
                />
              }
            />
          ))
        : null}
    </SettingsInsetGroup>
  )
}
