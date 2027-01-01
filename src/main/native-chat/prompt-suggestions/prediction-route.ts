import { createHash } from 'node:crypto'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { parseAgentCommand } from '#shared/agent-launch/startup/agent-command-plan'
import {
  HISTORY_CLEAN_SIDECAR_PREDICTORS,
  isPredictionModelId,
  type PromptSuggestionPredictorConfig
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export type CandidatePredictor = {
  agentId: (typeof HISTORY_CLEAN_SIDECAR_PREDICTORS)[number]
  model: string
}

export function resolveSidecarCandidate(
  config: PromptSuggestionPredictorConfig | undefined,
  disabledTuiAgents: readonly TuiAgent[] | undefined
): CandidatePredictor | null {
  if (
    config?.mode !== 'agent' ||
    !config.model ||
    !isPredictionModelId(config.model) ||
    !isTuiAgentEnabled(config.agentId, disabledTuiAgents)
  ) {
    return null
  }
  const agentId = HISTORY_CLEAN_SIDECAR_PREDICTORS.find((id) => id === config.agentId)
  return agentId ? { agentId, model: config.model } : null
}

type RouteSettings = Partial<
  Pick<
    GlobalSettings,
    | 'nativeChatPromptSuggestionPredictor'
    | 'disabledTuiAgents'
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
    | 'agentCmdOverrides'
    | 'agentDefaultEnv'
    | 'antigravityChatAuth'
  >
>

/** Reconfirm a fallback after changing its target or switching a managed login. */
export function predictionRoute(settings: RouteSettings): string | undefined {
  const target = resolveSidecarCandidate(
    settings.nativeChatPromptSuggestionPredictor,
    settings.disabledTuiAgents
  )
  if (!target) {
    return undefined
  }
  const { agentId, model } = target
  const override = settings.agentCmdOverrides?.[agentId]
  const plan = parseAgentCommand(
    agentId,
    override,
    process.platform === 'win32' ? 'literal' : 'escape'
  )
  if (
    !plan.ok ||
    plan.env ||
    plan.prefixArgs.length ||
    plan.divergesFromShell ||
    plan.binaryHasUnquotedShellSyntax ||
    Object.keys(settings.agentDefaultEnv?.[agentId] ?? {}).length
  ) {
    return undefined
  }
  const account =
    agentId === 'claude'
      ? [settings.activeClaudeManagedAccountId, settings.activeClaudeManagedAccountIdsByRuntime]
      : agentId === 'codex'
        ? [settings.activeCodexManagedAccountId, settings.activeCodexManagedAccountIdsByRuntime]
        : agentId === 'antigravity'
          ? settings.antigravityChatAuth?.method
          : undefined
  return createHash('sha256')
    .update(JSON.stringify([agentId, model, account, override]))
    .digest('hex')
}
