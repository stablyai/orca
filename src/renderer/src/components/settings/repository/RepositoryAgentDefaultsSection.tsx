import { useMemo, useState } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentModelOptionChoices } from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import {
  normalizeProjectAgentLaunchDefaults,
  type ProjectAgentLaunchDefaults
} from '../../../../../shared/agent-launch/choices/project-agent-launch-defaults'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useAppStore } from '@/store'
import { getProjectSetupRuntimeTarget } from '@/store/projects/project-host-routing'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { AgentChoiceControls } from '../../agent/launch-settings/AgentChoiceControls'
import { useAgentSettingsModelCatalog } from '../../agent/launch-settings/use-agent-settings-model-catalog'
import { Button } from '../../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { matchesSettingsSearch } from '../search/settings-search'

export function getRepositoryAgentDefaultsSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.projectAgentDefaults.title', 'Agent defaults'),
    description: t(
      'settings.projectAgentDefaults.description',
      'Default agent and model for new work in this project. Unset choices inherit this host’s defaults.'
    ),
    keywords: [t('settings.projectAgentDefaults.keywords', 'agent model reasoning effort default')]
  }
}

/** False when the host refused, dropped or failed the save. */
async function saveProjectDefaults(
  updateRepo: ProjectDefaultsSectionProps['updateRepo'],
  repoId: string,
  next: ProjectAgentLaunchDefaults | undefined
): Promise<boolean> {
  try {
    const result = await updateRepo(repoId, {
      agentLaunchDefaults: normalizeProjectAgentLaunchDefaults(next) ?? null
    })
    return result !== false
  } catch {
    return false
  }
}

type ProjectDefaultsSectionProps = {
  repo: Repo
  updateRepo: (
    id: string,
    updates: { agentLaunchDefaults: ProjectAgentLaunchDefaults | null }
  ) => void | Promise<boolean>
  forceVisible?: boolean
}

export function RepositoryAgentDefaultsSection(
  props: ProjectDefaultsSectionProps
): React.JSX.Element | null {
  const t = useTranslate()
  const search = useAppStore((state) => state.settingsSearchQuery)
  if (
    !props.forceVisible &&
    !matchesSettingsSearch(search, [getRepositoryAgentDefaultsSearchEntry(t)])
  ) {
    return null
  }
  return <RepositoryAgentDefaultsEditor {...props} />
}

function RepositoryAgentDefaultsEditor({
  repo,
  updateRepo,
  forceVisible
}: ProjectDefaultsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRepoExecutionHostId(repo)
  const parsed = parseExecutionHostId(hostId)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : undefined
  const settings = useAppStore((state) => state.settings)
  const status = useAppStore((state) =>
    environmentId ? state.runtimeStatusByEnvironmentId.get(environmentId) : undefined
  )
  const owner = environmentId
    ? {
        executionHostId: hostId,
        pairingRevision: getRuntimeEnvironmentRevision(environmentId),
        runtimeId: lastVerifiedRuntimeStatus(status)?.runtimeId,
        contact: String(status?.hostContactEpoch ?? '')
      }
    : null
  const { settings: hostSettings, pending } = useHostAgentMenuSettings(owner, settings, true, false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const defaults = repo.agentLaunchDefaults
  const selected = defaults?.defaultTuiAgent ?? hostSettings?.defaultTuiAgent
  const agent = selected && selected !== 'blank' ? selected : null
  const [editingAgent, setEditingAgent] = useState<TuiAgent | null>(null)
  const modelAgent = editingAgent ?? agent ?? 'codex'
  const target = useMemo(() => getProjectSetupRuntimeTarget(hostId), [hostId])
  const { catalog, usesSeedModels } = useAgentSettingsModelCatalog(modelAgent, target)
  const entry = getRepositoryAgentDefaultsSearchEntry(t)
  const save = async (next: ProjectAgentLaunchDefaults | undefined): Promise<void> => {
    setSaving(true)
    setError(false)
    const saved = await saveProjectDefaults(updateRepo, repo.id, next)
    setError(!saved)
    setSaving(false)
  }
  const saveChoices = (choice: AgentModelOptionChoices | undefined): void => {
    const choices = { ...defaults?.agentLaunchChoices }
    if (choice) {
      choices[modelAgent] = choice
    } else {
      delete choices[modelAgent]
    }
    void save({ ...defaults, agentLaunchChoices: choices })
  }
  const disabled = pending || saving
  const inherit = t('settings.projectAgentDefaults.inherit', 'Use host default')
  const blankLabel = t('settings.projectAgentDefaults.blank', 'Blank terminal')
  const agents = getAgentCatalog()
  const hostAgent = pending ? undefined : hostSettings?.defaultTuiAgent
  const hostAgentLabel =
    hostAgent === 'blank'
      ? blankLabel
      : agents.find((candidate) => candidate.id === hostAgent)?.label
  // Name what "inherit" resolves to, so the choice is not a guess.
  const inheritAgent = hostAgentLabel
    ? t('settings.projectAgentDefaults.inheritNamed', 'Use host default ({{value0}})', {
        value0: hostAgentLabel
      })
    : inherit
  const saveFailed =
    hostId === LOCAL_EXECUTION_HOST_ID
      ? t(
          'settings.projectAgentDefaults.saveFailedLocal',
          'Could not save project defaults. Try again.'
        )
      : t(
          'settings.projectAgentDefaults.saveFailed',
          'Could not save project defaults. Check the connection and update the project’s runtime if needed.'
        )
  return (
    <SearchableSetting {...entry} forceVisible={forceVisible}>
      <SettingsGroup title={entry.title} description={entry.description}>
        <SettingsRow
          label={t('settings.projectAgentDefaults.agent', 'Default agent')}
          control={
            <Select
              value={defaults?.defaultTuiAgent ?? 'inherit'}
              disabled={disabled}
              onValueChange={(value) => {
                const next =
                  value === 'inherit'
                    ? undefined
                    : (agents.find((candidate) => candidate.id === value)?.id ?? 'blank')
                // A new concrete default moves the model editor to it; inherit or blank pins the agent on screen,
                // since the fallback it was resolved from changes with this save.
                setEditingAgent(next && next !== 'blank' ? null : modelAgent)
                void save({ ...defaults, defaultTuiAgent: next })
              }}
            >
              <SelectTrigger aria-label={t('settings.projectAgentDefaults.agent', 'Default agent')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">{inheritAgent}</SelectItem>
                <SelectItem value="blank">{blankLabel}</SelectItem>
                {agents.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          label={t('settings.projectAgentDefaults.modelsFor', 'Model defaults for')}
          control={
            <Select
              value={modelAgent}
              disabled={disabled}
              onValueChange={(value) =>
                setEditingAgent(agents.find((candidate) => candidate.id === value)?.id ?? null)
              }
            >
              <SelectTrigger
                aria-label={t('settings.projectAgentDefaults.modelsFor', 'Model defaults for')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {agents.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <div className="py-3">
          <AgentChoiceControls
            agent={modelAgent}
            value={defaults?.agentLaunchChoices?.[modelAgent]}
            liveCatalog={catalog}
            usesSeedModels={usesSeedModels}
            inheritedModel={hostSettings?.agentLaunchChoices?.[modelAgent]?.model}
            optionIds={['effort']}
            layout="rows"
            disabled={disabled}
            defaultLabels={{ model: inherit, options: { effort: inherit } }}
            onChange={saveChoices}
          />
        </div>
        <div className="py-3">
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || !defaults}
            onClick={() => void save(undefined)}
          >
            {t('settings.projectAgentDefaults.resetAll', 'Reset all project defaults')}
          </Button>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {saveFailed}
            </p>
          ) : null}
        </div>
      </SettingsGroup>
    </SearchableSetting>
  )
}
