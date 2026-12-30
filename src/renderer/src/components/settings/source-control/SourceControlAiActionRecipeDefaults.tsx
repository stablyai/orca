import { useMemo } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type {
  SourceControlAiSettings,
  SourceControlAiSettingsPatch
} from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import {
  CUSTOM_AGENT_ID,
  type CustomAgentId
} from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'

import {
  SOURCE_CONTROL_ACTION_IDS,
  setSourceControlActionAgentDefault,
  type SourceControlActionRecipe,
  type SourceControlActionId,
  type SourceControlAiActionDefaults
} from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { Label } from '../../ui/label'
import { useRepos } from '@/store/repos/use-repository-catalog'
import {
  summarizeReposOverridingActionRecipe,
  type SourceControlActionRecipeOverrideSummary
} from '../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getRepositorySourceControlAiActionRecipeSectionId } from '../repository/repository-settings-targets'
import { matchesSettingsSearch } from '../search/settings-search'
import { SourceControlActionRecipeRow } from './SourceControlActionRecipeRow'
import { getSourceControlActionLabel } from './source-control-action-recipe-options'
import { getSourceControlAiActionRecipeSectionId } from './source-control-ai-settings-targets'
import { SourceControlActionRepoOverrideNote } from './SourceControlActionRepoOverrideNote'
import { retireActionLaunchPreferences } from './source-control-ai-action-recipe-draft'
import { useSourceControlActionRecipeDraftState } from './source-control-action-recipe-draft-state'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useSourceControlActionAgentInventory } from './use-source-control-action-agent'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

type SourceControlAiActionRecipeDefaultsProps = {
  config: SourceControlAiSettings
  customPromptDiscardSignal?: number
  onCustomPromptDirtyChange?: (dirty: boolean) => void
  searchQuery: string
  writeConfig: (patch: SourceControlAiSettingsPatch) => Promise<void>
  /** The host selected in Settings, whose models this device's action recipes choose from. */
  remoteEnvironmentId?: string
  hostDisabledTuiAgents?: TuiAgent[]
}

const ACTION_RECIPES_SEARCH_ENTRY = {
  get title() {
    return translate(
      'auto.components.settings.SourceControlAiActionRecipeDefaults.a79c567194',
      'Action recipes'
    )
  },
  get description() {
    return translate(
      'auto.components.settings.SourceControlAiActionRecipeDefaults.cf01d41bce',
      'Agent, CLI arguments, and command template used by each Source Control AI button.'
    )
  },
  get keywords() {
    return [
      translate('auto.components.settings.SourceControlAiActionRecipeDefaults.926d58e87f', 'agent'),
      translate(
        'auto.components.settings.SourceControlAiActionRecipeDefaults.db9bd75d10',
        'arguments'
      ),
      translate('auto.components.settings.SourceControlAiActionRecipeDefaults.2576299196', 'args'),
      translate('auto.components.settings.SourceControlAiActionRecipeDefaults.673369fe0c', 'cli'),
      translate(
        'auto.components.settings.SourceControlAiActionRecipeDefaults.d74fdc776c',
        'command'
      ),
      translate('auto.components.settings.SourceControlAiActionRecipeDefaults.eb7e8f3b39', 'model'),
      translate(
        'auto.components.settings.SourceControlAiActionRecipeDefaults.2037c78a6f',
        'template'
      ),
      translate('auto.components.settings.SourceControlAiActionRecipeDefaults.cb67b938c5', 'fix'),
      translate(
        'auto.components.settings.SourceControlAiActionRecipeDefaults.06a9dab64d',
        'checks'
      ),
      translate(
        'auto.components.settings.SourceControlAiActionRecipeDefaults.e5b24893ba',
        'commit'
      ),
      translate(
        'auto.components.settings.SourceControlAiActionRecipeDefaults.7ab1437a12',
        'pull request'
      ),
      ...SOURCE_CONTROL_ACTION_IDS.map((actionId) => getSourceControlActionLabel(actionId))
    ]
  }
}

export function SourceControlAiActionRecipeDefaults({
  config,
  customPromptDiscardSignal,
  onCustomPromptDirtyChange,
  searchQuery,
  writeConfig,
  remoteEnvironmentId,
  hostDisabledTuiAgents
}: SourceControlAiActionRecipeDefaultsProps): React.JSX.Element | null {
  const t = useTranslate()
  useSourceControlActionAgentInventory(
    config.enabled && matchesSettingsSearch(searchQuery, ACTION_RECIPES_SEARCH_ENTRY)
  )
  const allRepos = useRepos()
  // Memoize the O(actions × repos) override scan so sibling recipe typing cannot repeat it.
  const repos = useMemo(() => allRepos.filter((repo) => !isFolderRepo(repo)), [allRepos])
  const overrideSummaries = useMemo(
    () =>
      Object.fromEntries(
        SOURCE_CONTROL_ACTION_IDS.map((actionId) => [
          actionId,
          summarizeReposOverridingActionRecipe({ repos, actionId })
        ])
      ) as Record<SourceControlActionId, SourceControlActionRecipeOverrideSummary>,
    [repos]
  )
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const {
    actionRecipeDraftState,
    savingActionTemplateIds,
    onActionTemplateChange,
    onActionAgentArgsChange,
    onActionLaunchPreferencesChange,
    retireActionAgentDocument,
    onTextModelChoiceChange,
    saveActionTemplateDraft,
    discardActionTemplateDraft,
    appendVariable
  } = useSourceControlActionRecipeDraftState({
    config,
    customPromptDiscardSignal,
    onCustomPromptDirtyChange,
    writeConfig
  })

  const writeActionDefault = async (
    update: (actions: SourceControlAiActionDefaults | undefined) => SourceControlAiActionDefaults
  ): Promise<boolean> => {
    try {
      await writeConfig((current) => {
        return { actions: update(current.actions) }
      })
      return true
    } catch (error) {
      console.error('Failed to save Source Control AI action agent default', error)
      toast.error(
        t(
          'auto.components.settings.SourceControlAiActionRecipeDefaults.b5f46664d3',
          'Failed to save Source Control AI action default: {{value0}}',
          { value0: readIpcErrorDetail(error) ?? 'Unknown error' }
        )
      )
      return false
    }
  }

  const onActionAgentChange = async (
    actionId: SourceControlActionId,
    value: string,
    choice?: Pick<SourceControlActionRecipe, 'surface'>
  ): Promise<void> => {
    const agentId =
      value === '__default_agent__'
        ? null
        : value === CUSTOM_AGENT_ID
          ? CUSTOM_AGENT_ID
          : (value as TuiAgent)
    const changed = config.actions?.[actionId]?.agentId !== agentId
    const captured = actionRecipeDraftState.values[actionId].launchPreferences
    const saved = await writeActionDefault((actions) => {
      const next = setSourceControlActionAgentDefault(actions, actionId, agentId)
      if (choice) {
        const { surface: _previous, ...recipe } = next[actionId] ?? {}
        next[actionId] = { ...recipe, ...(choice.surface ? { surface: choice.surface } : {}) }
      }
      return next
    })
    if (saved && changed) {
      retireActionAgentDocument(actionId, agentId)
    }
    if (saved && changed && captured) {
      onActionLaunchPreferencesChange(actionId, (current) =>
        retireActionLaunchPreferences(current, captured, agentId)
      )
    }
  }

  const openRepoSourceControlAiSettings = (
    repoId: string,
    actionId: SourceControlActionId
  ): void => {
    openSettingsTarget({
      pane: 'repo',
      repoId,
      sectionId: getRepositorySourceControlAiActionRecipeSectionId(repoId, actionId)
    })
    openSettingsPage()
  }

  if (!config.enabled || !matchesSettingsSearch(searchQuery, ACTION_RECIPES_SEARCH_ENTRY)) {
    return null
  }

  return (
    <SearchableSetting
      title={ACTION_RECIPES_SEARCH_ENTRY.title}
      description={ACTION_RECIPES_SEARCH_ENTRY.description}
      keywords={ACTION_RECIPES_SEARCH_ENTRY.keywords}
      className="space-y-3 py-3"
    >
      <div className="space-y-0.5">
        <Label>{ACTION_RECIPES_SEARCH_ENTRY.title}</Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.SourceControlAiActionRecipeDefaults.bf84dea6af',
            'Use variables to include context. Default follows your preferred agent.'
          )}
        </p>
      </div>
      <div className="space-y-3">
        {SOURCE_CONTROL_ACTION_IDS.map((actionId) => {
          const recipe = config.actions?.[actionId]
          const selectedAgent = recipe?.agentId ?? null
          const overrideSummary = overrideSummaries[actionId]
          return (
            <SourceControlActionRecipeRow
              source={config}
              onTextModelChoiceChange={onTextModelChoiceChange}
              writeSourceControlAiSettings={writeConfig}
              setupDiscardSignal={customPromptDiscardSignal}
              key={actionId}
              actionId={actionId}
              sectionId={getSourceControlAiActionRecipeSectionId(actionId)}
              remoteEnvironmentId={remoteEnvironmentId}
              hostDisabledTuiAgents={hostDisabledTuiAgents}
              selectedAgent={selectedAgent as TuiAgent | CustomAgentId | null}
              draftValue={actionRecipeDraftState.values[actionId]}
              baseValue={actionRecipeDraftState.baseValues[actionId]}
              isSavingTemplate={savingActionTemplateIds[actionId] === true}
              repoOverrideNote={
                <SourceControlActionRepoOverrideNote
                  summary={overrideSummary}
                  onReviewRepo={(repoId) => openRepoSourceControlAiSettings(repoId, actionId)}
                />
              }
              surface={recipe?.surface}
              onAgentChange={(id, value, choice) => void onActionAgentChange(id, value, choice)}
              launchPreferences={actionRecipeDraftState.values[actionId].launchPreferences}
              onLaunchPreferencesChange={(id, value, userArgs, nodes) =>
                void onActionLaunchPreferencesChange(id, value, userArgs, nodes)
              }
              onTemplateChange={onActionTemplateChange}
              onAgentArgsChange={onActionAgentArgsChange}
              onAppendVariable={appendVariable}
              onDiscard={discardActionTemplateDraft}
              onSave={(id) => void saveActionTemplateDraft(id).catch(console.error)}
            />
          )
        })}
      </div>
    </SearchableSetting>
  )
}
