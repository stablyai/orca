import { useMemo } from 'react'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import type { NewTabAgentMenuModel } from '../../agent/launch-menu/new-tab-agent-menu-model'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { SourceControlTextActionId } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { listedAgentIds } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { hiddenDuplicateOpenCodeId } from '../../../../../shared/agent-launch/picker/opencode-duplicate-picker'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useOpenCodeDuplicateInstall } from '@/lib/agent-session/launch/inventory/use-opencode-duplicate-install'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { sourceControlModelLabel, sourceControlThinkingLabel } from './source-control-model-label'
import type { CommitMessageAiSettings } from '../../../../../shared/source-control/ai/generation/commit-message-ai-types'
import {
  listCommitMessageAgentCapabilities,
  type CommitMessageAgentCapability
} from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  agentPickerDraft,
  type AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  commitMessageAgentLabel,
  resolveCommitMessageSelectedModel,
  resolveCommitMessageSelectedThinking
} from './commit-message-settings-selection'
import type { Translate } from '../../../i18n/use-translate'

export function aiCommitPrPickerEntry(
  capability: CommitMessageAgentCapability,
  config: CommitMessageAiSettings,
  t?: Translate
): AgentPickerEntry {
  const model = resolveCommitMessageSelectedModel(config, capability)
  const effort = resolveCommitMessageSelectedThinking(config, model)
  return {
    agent: capability.id,
    label: commitMessageAgentLabel(capability.id, capability),
    rows: [{ agent: capability.id, kind: 'cli' }],
    surfaces: ['terminal'],
    defaultSurface: 'terminal',
    terminal: { model: model.id, ...(effort ? { options: { effort } } : {}) },
    structured: {},
    arguments: '',
    textGeneration: {
      modelInArguments: false,
      effortInArguments: false,
      modelArgumentsUnrecognized: false,
      effortArgumentsUnrecognized: false,
      effortInModel: false,
      effortByModel: Object.fromEntries(
        capability.models.map((model) => [
          model.id,
          resolveCommitMessageSelectedThinking(config, model)
        ])
      )
    },
    catalog: {
      origin: 'probe',
      fetchedAt: 0,
      models: capability.models.map((model) => ({
        id: model.id,
        label: sourceControlModelLabel(model, t),
        isDefault: model.id === capability.defaultModelId,
        efforts:
          model.thinkingLevels?.map((level) => ({
            value: level.id,
            label: sourceControlThinkingLabel(level, t)
          })) ?? [],
        defaultEffort: model.defaultThinkingLevel
      }))
    }
  }
}

export function aiCommitPrPickerDraft(entry: AgentPickerEntry) {
  return { ...agentPickerDraft(entry), choices: entry.terminal }
}

export function buildCommitMessageBaseEntries(
  actionId: SourceControlTextActionId
): AgentPickerEntry[] {
  const catalog = getAgentCatalog()
  return listCommitMessageAgentCapabilities(actionId).map((capability) => ({
    agent: capability.id,
    label: catalog.find((agent) => agent.id === capability.id)?.label ?? capability.id,
    rows: [{ agent: capability.id, kind: 'cli' }],
    surfaces: ['terminal'],
    defaultSurface: 'terminal',
    terminal: {},
    structured: {},
    catalog: { origin: 'unknown' },
    arguments: ''
  }))
}

export function useCommitMessagePickerDetection(
  baseEntries: AgentPickerEntry[],
  executionHostId: ExecutionHostId | undefined,
  enabled: boolean,
  disabledTuiAgentsOverride?: readonly TuiAgent[],
  kept?: TuiAgent | null
): { entries: AgentPickerEntry[]; model: NewTabAgentMenuModel } {
  const localDisabledTuiAgents = useAppStoreKey(
    'settings',
    (settings) => settings?.disabledTuiAgents
  )
  const disabledTuiAgents = disabledTuiAgentsOverride ?? localDisabledTuiAgents
  const detectionTarget = useMemo(
    () =>
      enabled
        ? (agentDetectionTargetForHost(executionHostId) ?? { kind: 'local' as const })
        : undefined,
    [enabled, executionHostId]
  )
  const detection = useDetectedAgents(detectionTarget, 'enabled')
  const openCodeDuplicate = useOpenCodeDuplicateInstall(detection.detectedIds, detectionTarget)
  const readyAgentIds = useMemo(
    () =>
      new Set(
        listedAgentIds({
          detected: detection.detectedIds,
          disabled: disabledTuiAgents,
          openCodeDuplicate,
          openCodePreferred: kept
        })
      ),
    [detection.detectedIds, disabledTuiAgents, kept, openCodeDuplicate]
  )
  const enabledDetectedIds = useMemo(
    () => listedAgentIds({ detected: detection.detectedIds, disabled: disabledTuiAgents }),
    [detection.detectedIds, disabledTuiAgents]
  )
  const hiddenOpenCode = hiddenDuplicateOpenCodeId(enabledDetectedIds, openCodeDuplicate, kept)
  const unreadyReason = detection.detectedIds === null ? 'check-failed' : 'not-installed'
  const entries = useMemo(() => {
    const built = baseEntries
      .filter((entry) => entry.agent !== hiddenOpenCode || entry.agent === kept)
      .map((entry): AgentPickerEntry => ({
        ...entry,
        rows: [
          readyAgentIds.has(entry.agent)
            ? { agent: entry.agent, kind: 'cli', executionHostId }
            : {
                agent: entry.agent,
                kind: 'chat-unavailable',
                reason: unreadyReason,
                executionHostId
              }
        ]
      }))
    return [
      ...built.filter((entry) => readyAgentIds.has(entry.agent)),
      ...built.filter((entry) => !readyAgentIds.has(entry.agent))
    ]
  }, [baseEntries, hiddenOpenCode, kept, readyAgentIds, executionHostId, unreadyReason])
  const loading =
    Boolean(detectionTarget) &&
    detection.detectedIds === null &&
    !detection.detectionFailed &&
    !detection.needsServerUpdate
  const model = useMemo<NewTabAgentMenuModel>(
    () =>
      loading
        ? { state: 'loading', placeholderCount: 2 }
        : { state: 'settled', rows: entries.flatMap((entry) => entry.rows), detection },
    [loading, entries, detection]
  )
  return { entries, model }
}
