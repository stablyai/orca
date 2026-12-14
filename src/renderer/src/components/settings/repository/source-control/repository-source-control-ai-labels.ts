import { lowerActionArgumentChoices } from '../../../../../../shared/source-control/ai/recipes/source-control-action-argument-document'
import {
  sourceControlActionSelectedPreferences,
  sourceControlActionExecutionArgs
} from '../../../../../../shared/source-control/ai/recipes/source-control-action-launch-preferences'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { readActionModelSelection } from '../../../../../../shared/source-control/ai/recipes/source-control-action-model-selection'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  type SourceControlActionId,
  type SourceControlActionRecipe
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type {
  RepoSourceControlAiOverrides,
  SourceControlAiSettings
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import type { CustomAgentId } from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { isCustomAgentId } from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export const ACTION_MODE_INHERIT = 'inherit'
export const ACTION_MODE_OVERRIDE = 'override'
export const DEFAULT_AGENT_VALUE = '__default_agent__'
export const CUSTOM_COMMAND_MODE_INHERIT = 'inherit'
export const CUSTOM_COMMAND_MODE_REPO = 'repo'

export function readInheritedAgentArgs(
  source: SourceControlAiSettings,
  actionId: SourceControlActionId
): string {
  return lowerActionArgumentChoices(source.actions?.[actionId] ?? {}) ?? ''
}

export function actionAgentSelectValue(
  agentId: TuiAgent | CustomAgentId | null | undefined
): string {
  return agentId ?? DEFAULT_AGENT_VALUE
}

export function resolveAgentArgsPlaceholderAgent(
  agentId: TuiAgent | CustomAgentId | null | undefined,
  source: SourceControlAiSettings,
  actionId: SourceControlActionId,
  defaultTuiAgent: TuiAgent | 'blank' | null | undefined
): TuiAgent | null {
  const effectiveAgent = agentId === undefined ? source.actions?.[actionId]?.agentId : agentId
  if (effectiveAgent && !isCustomAgentId(effectiveAgent)) {
    return effectiveAgent
  }
  return defaultTuiAgent && defaultTuiAgent !== 'blank' ? defaultTuiAgent : null
}

export function getRepositoryActionLabel(actionId: SourceControlActionId, t: Translate): string {
  switch (actionId) {
    case 'commitMessage':
      return t('auto.components.right.sidebar.SourceControl.b94112eb9e', 'Commit message')
    case 'branchName':
      return t('gitGraph.branchName', 'Branch name')
    case 'pullRequest':
      return t('settings.projectAction.pullRequest', 'Pull request details')
    case 'fixCommitFailure':
      return t('settings.projectAction.fixCommitFailure', 'Commit failure fixes')
    case 'fixPushFailure':
      return t('settings.projectAction.fixPushFailure', 'Push failure fixes')
    case 'fixChecks':
      return t('settings.projectAction.fixChecks', 'Broken checks fixes')
    case 'resolveConflicts':
      return t('settings.projectAction.resolveConflicts', 'Conflict resolution')
    case 'resolveComments':
      return t('settings.projectAction.resolveComments', 'Review comment resolution')
  }
}

export function actionScopeLabel(hasOverride: boolean, t: Translate = translate): string {
  return hasOverride
    ? t('settings.projectAction.repoScope', 'Customized for this repository')
    : t('settings.projectAction.globalScope', 'Using global settings')
}

export function commandTemplateStateLabel(
  args: {
    hasOverride: boolean
    inheritedTemplate: string
    actionId: SourceControlActionId
  },
  t: Translate = translate
): string {
  if (args.hasOverride) {
    return t('settings.projectAction.repoPrompt', 'Repository custom prompt')
  }
  return args.inheritedTemplate === DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES[args.actionId]
    ? t('settings.projectAction.defaultPrompt', 'Orca default prompt')
    : t('settings.projectAction.globalPrompt', 'Global custom prompt')
}

export function agentArgsStateLabel(
  args: {
    recipe: SourceControlActionRecipe
    agent: TuiAgent | null
    override: NonNullable<RepoSourceControlAiOverrides['actionOverrides']>[SourceControlActionId]
  },
  t: Translate = translate
): string {
  const choices = args.agent
    ? sourceControlActionSelectedPreferences(args.recipe, args.agent)
    : undefined
  const hasChoices =
    choices?.agentId === args.agent &&
    Boolean(choices?.model || Object.keys(choices?.options ?? {}).length)
  if (
    !(
      args.agent ? sourceControlActionExecutionArgs(args.recipe, args.agent) : args.recipe.agentArgs
    )?.trim() &&
    !hasChoices
  ) {
    return t('settings.projectAction.noArgs', 'No args')
  }
  const ownChoices = args.override?.launchPreferences
  const ownsChoices = Boolean(readActionModelSelection(ownChoices))
  return args.override?.agentArgs !== undefined || ownsChoices
    ? t('settings.projectAction.repoArgs', 'Repository custom args')
    : t('settings.projectAction.globalArgs', 'Global custom args')
}
