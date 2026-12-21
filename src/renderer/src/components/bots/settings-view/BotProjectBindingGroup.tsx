import { useEffect, useMemo, useState } from 'react'
import { FileText, FolderKanban, KeyRound } from 'lucide-react'
import { BOTS_PROJECT_AGENTS_MD_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { useBotHostHas } from '@/lib/bot-host-status'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  agentsMdBinding,
  agentsMdEligibility,
  matchesAgentsMdBinding
} from '../../../../../shared/bots/bot-project-agents-md'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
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
import { SettingsInsetRow } from './BotSettingsRows'

type BotProjectBindingGroupProps = {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}

const STANDALONE_VALUE = '__standalone__'

function useLocalCheckout(binding: ReturnType<typeof agentsMdBinding> | undefined): boolean {
  const letter = binding?.path.match(/^([A-Za-z]):[\\/]/)?.[1]?.toUpperCase()
  const [verified, setVerified] = useState<typeof binding>()
  const windows = window.api.platform.get().platform === 'win32'
  useEffect(() => {
    if (!windows || !letter || letter === 'C') {
      return
    }
    let active = true
    void window.api.wslDriveProject
      ?.mappedDrives([letter], { fresh: true })
      .catch(() => [])
      .then((answers) => {
        if (active) {
          const drive = answers?.find((entry) => entry.letter === letter)
          setVerified(drive?.share === null ? binding : undefined)
        }
      })
    return () => {
      active = false
    }
  }, [binding, letter, windows])
  return !!binding && (windows ? !!letter && (letter === 'C' || verified === binding) : !letter)
}

export function BotProjectBindingGroup({
  bot,
  update
}: BotProjectBindingGroupProps): React.JSX.Element {
  const t = useTranslate()
  const supportsAgentsMd = useBotHostHas(bot.hostId, BOTS_PROJECT_AGENTS_MD_RUNTIME_CAPABILITY)
  const agentsLabel = t('bots.settingsView.loadProjectAgentsMd', 'Load project AGENTS.md')
  const projects = useAppStoreKey('projects')
  const boundProject = projects.find((entry) => entry.id === bot.projectId) ?? null
  const local = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const { platform, osRelease } = window.api.platform.get()
  const supported =
    platform === 'win32' ||
    platform === 'linux' ||
    (platform === 'darwin' && Number(osRelease?.split('.')[0]) >= 12)
  const eligibility = useAppStoreFields(
    ['repos', 'projectHostSetups', 'settings'],
    ({ repos, projectHostSetups, settings }) =>
      boundProject && supportsAgentsMd && local && supported
        ? agentsMdEligibility(
            boundProject.id,
            projects,
            repos,
            projectHostSetups,
            settings?.agentWorkspaceTrustEnabled
          )
        : 'checkout'
  )
  const repo = typeof eligibility === 'string' ? undefined : eligibility
  const candidate = useMemo(
    () => (boundProject && repo ? agentsMdBinding(boundProject.id, repo) : undefined),
    [boundProject, repo]
  )
  const binding = useLocalCheckout(candidate) ? candidate : undefined
  const stale = bot.loadProjectAgentsMd && !matchesAgentsMdBinding(bot.loadProjectAgentsMd, binding)
  const detail = !local
    ? t(
        'bots.settingsView.agentsMdHost',
        'Automatic loading can only be enabled on the computer hosting this bot.'
      )
    : !supported
      ? t(
          'bots.settingsView.agentsMdPlatform',
          'Automatic loading requires Windows, Linux or macOS 12 or later and a checkout path without symbolic links.'
        )
      : eligibility === 'trust'
        ? t(
            'bots.settingsView.agentsMdTrust',
            'Automatic loading is unavailable because workspace trust is off for this repository or all agents.'
          )
        : !binding
          ? t(
              'bots.settingsView.agentsMdCheckout',
              'Automatic loading requires one ready local Git checkout outside WSL with no conflicting host or folder bindings.'
            )
          : stale
            ? t(
                'bots.settingsView.agentsMdStale',
                'The approved checkout changed. Turn this off and back on to approve the current checkout.'
              )
            : t(
                'bots.settingsView.loadProjectAgentsMdDetail',
                'Only the owner’s new Home Chats use the root file of a single trusted local repository. A configured instructions path takes priority.'
              )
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
      {(bot.projectId || bot.loadProjectAgentsMd) && supportsAgentsMd && !bot.shareViewer ? (
        <SettingsInsetRow
          icon={<FileText />}
          title={agentsLabel}
          detail={detail}
          wrapDetail
          end={
            <Switch
              size="compact"
              checked={!!bot.loadProjectAgentsMd}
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
    </>
  )
}
