import type {
  TextModelChange,
  TextActionPickerProps
} from './source-control-text-action-picker-props'
import { memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { shallow, useShallow } from '@/store/shallow'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useAppStore } from '@/store/index'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { useTranslate } from '@/i18n/use-translate'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  getRepoCommitMessageModelDiscoveryHostKey,
  LOCAL_COMMIT_MESSAGE_HOST_KEY
} from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  getCommitMessageAgentCapability,
  isCustomAgentId,
  resolveCommitMessageAgentChoice
} from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  getDiscoveredModels,
  getTextGenerationModels,
  readSourceControlAiModelChoiceForHost,
  resolveThinkingLevel
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import { normalizeSourceControlAiSettings } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { projectSourceControlAiToLegacyCommitMessageAi } from '../../../../../../shared/source-control/ai/settings/source-control-ai-legacy-projection'
import { resolveSourceControlAiActionModelDefault } from '../../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { saveSourceControlTextPickerDraft } from './source-control-text-action-picker-save'
import { registeredRepoTextModelHostKeys } from './source-control-text-action-model-replay'

import { useTextActionModelDiscovery } from './use-text-action-model-discovery'
import { textActionPickerEntryView } from './source-control-text-action-picker-entries'
import {
  AI_TEXT_ACTION_IDS,
  isGlobalAiTextAction
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiSettingsPatch } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import {
  agentPickerDraft,
  agentPickerEffectiveChoices,
  type AgentPickerEntry,
  type AgentPickerDraft
} from '../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NewTabAgentMenuRow } from '../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { listedAgentIds } from '../../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { getAgentCatalogForAction } from '../source-control-action-recipe-options'

export function SourceControlTextActionAgentPicker(props: TextActionPickerProps) {
  const current = useRef(props)
  useLayoutEffect(() => {
    current.current = props
  })
  const onAgentChange = useCallback((value: string) => current.current.onAgentChange(value), [])
  const onChange = useCallback<TextModelChange>(
    (choice, args, edits) => current.current.onChange?.(choice, args, edits),
    []
  )
  const write = useCallback(
    (patch: SourceControlAiSettingsPatch) =>
      current.current.writeSourceControlAiSettings?.(patch) ?? Promise.resolve(),
    []
  )
  return (
    <TextActionPicker
      {...props}
      onAgentChange={onAgentChange}
      onChange={onChange}
      writeSourceControlAiSettings={props.writeSourceControlAiSettings ? write : undefined}
    />
  )
}

const TextActionPicker = memo(
  function TextActionPicker(props: TextActionPickerProps) {
    const t = useTranslate()
    useUiLanguageRevision()
    const settings = useAppStore(
      useShallow(
        (state) =>
          state.settings && {
            sourceControlAi: state.settings.sourceControlAi,
            commitMessageAi: state.settings.commitMessageAi,
            defaultTuiAgent: state.settings.defaultTuiAgent,
            disabledTuiAgents: state.settings.disabledTuiAgents
          }
      )
    )
    const repoId = props.repoId
    // The cached index keeps store publications from rescanning every repository per card.
    const repo = useAppStore((state) =>
      repoId ? getIndexedReposById(state.repos, repoId)[0] : undefined
    )
    const operation = AI_TEXT_ACTION_IDS.find((id) => id === props.actionId)
    if (!operation) {
      throw new Error('Text action required')
    }
    const source = useMemo(
      () =>
        props.source ??
        normalizeSourceControlAiSettings(settings?.sourceControlAi, settings?.commitMessageAi),
      [props.source, settings?.sourceControlAi, settings?.commitMessageAi]
    )
    const executionHostId = repo ? getRepoExecutionHostId(repo) : 'local'
    const host = parseRoutableExecutionHostId(executionHostId)
    const hostKey = repo
      ? getRepoCommitMessageModelDiscoveryHostKey(repo)
      : LOCAL_COMMIT_MESSAGE_HOST_KEY
    const scope = props.repoId ? 'repo' : 'global'
    const hasRepo = Boolean(repo)
    const detectionTarget = useMemo(
      () =>
        props.repoId && !hasRepo
          ? undefined
          : (agentDetectionTargetForHost(executionHostId) ??
            (props.repoId ? undefined : { kind: 'local' as const })),
      [props.repoId, hasRepo, executionHostId]
    )
    const detection = useDetectedAgents(detectionTarget, 'enabled')
    const discovery = useTextActionModelDiscovery(
      hostKey,
      props.repoId,
      props.writeSourceControlAiSettings
    )
    const choice = props.draft.modelChoice
    const defaultAgent = settings?.defaultTuiAgent
    const disabledAgents = settings?.disabledTuiAgents
    const readyAgentIds = useMemo(
      () => new Set(listedAgentIds({ detected: detection.detectedIds, disabled: disabledAgents })),
      [detection.detectedIds, disabledAgents]
    )
    const legacy = settings?.commitMessageAi
    const repoAi = props.repoAi
    const catalogEntries = useMemo(() => {
      const inheritedChoices = { ...source.modelOverridesByOperation }
      if (scope === 'global') {
        delete inheritedChoices[operation]
      }
      const inheritedSource = { ...source, modelOverridesByOperation: inheritedChoices }
      const repoChoices = { ...repoAi?.modelOverridesByOperation }
      if (!isGlobalAiTextAction(operation)) {
        delete repoChoices[operation]
      }
      const inheritedRepo = { ...repoAi, modelOverridesByOperation: repoChoices }
      const inheritedLegacy = projectSourceControlAiToLegacyCommitMessageAi(inheritedSource, legacy)
      // The card's draft choice is what Save writes, so defaults preview clears against it.
      const ownSource =
        scope === 'global'
          ? {
              ...source,
              modelOverridesByOperation: {
                ...source.modelOverridesByOperation,
                [operation]: choice
              }
            }
          : source
      const ownRepo =
        scope === 'repo'
          ? {
              ...repoAi,
              modelOverridesByOperation: {
                ...repoAi?.modelOverridesByOperation,
                [operation]: choice
              }
            }
          : undefined
      const built = getAgentCatalogForAction(operation, null).flatMap(
        (agent): AgentPickerEntry[] => {
          const capability = getCommitMessageAgentCapability(agent.id)
          if (!capability) {
            return []
          }
          const discovered = getDiscoveredModels(source, legacy, hostKey, agent.id)
          const forcedSource = {
            ...ownSource,
            discoveredModelsByAgent: {},
            discoveredModelsByAgentByHost: { [hostKey]: { [agent.id]: discovered } },
            actions: {
              ...source.actions,
              [operation]: { ...source.actions?.[operation], agentId: agent.id }
            }
          }
          const forcedRepo = !isGlobalAiTextAction(operation)
            ? {
                sourceControlAi: {
                  ...(ownRepo ?? repoAi),
                  actionOverrides: {
                    ...repoAi?.actionOverrides,
                    [operation]: { ...repoAi?.actionOverrides?.[operation], agentId: agent.id }
                  }
                }
              }
            : null
          const inherited = resolveSourceControlAiActionModelDefault(
            {
              settings: {
                sourceControlAi: forcedSource,
                commitMessageAi: legacy,
                defaultTuiAgent: defaultAgent
              },
              repo: forcedRepo,
              operation,
              discoveryHostKey: hostKey
            },
            scope
          )
          const params = inherited.ok ? inherited.value.params : undefined
          const models = new Map(
            getTextGenerationModels(capability.models, source, legacy, hostKey, agent.id).map(
              (model) => [model.id, model]
            )
          )
          const effortByModel = Object.fromEntries(
            [...models.values()].map((model) => [
              model.id,
              resolveThinkingLevel({
                model,
                source: ownSource,
                legacy,
                repoOverrides: ownRepo,
                operation
              })
            ])
          )
          const row: NewTabAgentMenuRow = readyAgentIds.has(agent.id)
            ? { agent: agent.id, kind: 'cli' }
            : { agent: agent.id, kind: 'chat-unavailable', reason: 'not-installed' }
          return [
            {
              agent: agent.id,
              label: agent.label,
              rows: [row],
              surfaces: ['terminal'],
              defaultSurface: 'terminal',
              arguments: '',
              terminal: {
                model: params?.model ?? capability.defaultModelId,
                ...(params?.thinkingLevel ? { options: { effort: params.thinkingLevel } } : {})
              },
              structured: {},
              textGeneration: {
                defaultLabel: '',
                effortByModel,
                modelInArguments: false,
                effortInArguments: false,
                modelArgumentsUnrecognized: false,
                effortArgumentsUnrecognized: false,
                effortInModel: false
              },
              catalog: {
                origin: 'probe',
                fetchedAt: 0,
                models: [...models.values()].map((model) => ({
                  id: model.id,
                  label: model.label,
                  isDefault: model.id === params?.model,
                  efforts:
                    model.thinkingLevels?.map((level) => ({
                      value: level.id,
                      label: level.label
                    })) ?? [],
                  defaultEffort: resolveThinkingLevel({
                    model,
                    source: inheritedSource,
                    legacy: inheritedLegacy,
                    repoOverrides: inheritedRepo,
                    operation
                  })
                }))
              }
            }
          ]
        }
      )
      return [
        ...built.filter((entry) => readyAgentIds.has(entry.agent)),
        ...built.filter((entry) => !readyAgentIds.has(entry.agent))
      ]
    }, [source, repoAi, operation, scope, hostKey, choice, defaultAgent, legacy, readyAgentIds])
    const agentArgs = props.draft.agentArgs ?? ''
    const ownerKey = JSON.stringify([operation, hostKey, agentArgs])
    const entries = catalogEntries.map((entry) =>
      textActionPickerEntryView(entry, ownerKey, agentArgs, discovery.listing === entry.agent, t)
    )
    const draftForEntry = (entry: AgentPickerEntry): AgentPickerDraft => {
      const saved = readSourceControlAiModelChoiceForHost(choice, hostKey, entry.agent)
      const models = entry.catalog.origin !== 'unknown' ? entry.catalog.models : []
      // A pick this host can't run falls through to what generation runs instead.
      const selectedModel = saved && models.some((model) => model.id === saved) ? saved : undefined
      const model = selectedModel ?? entry.terminal.model
      const effort = entry.textGeneration?.effortByModel[model ?? '']
      return {
        ...agentPickerDraft(entry),
        arguments: '',
        choices: {
          ...(selectedModel ? { model: selectedModel } : {}),
          ...(effort ? { options: { effort } } : {})
        }
      }
    }
    const resolvedAgent = resolveCommitMessageAgentChoice(props.agent, defaultAgent, disabledAgents)
    const activeAgent = resolvedAgent && !isCustomAgentId(resolvedAgent) ? resolvedAgent : null
    const active = entries.find((entry) => entry.agent === activeAgent)
    const effective = active
      ? agentPickerEffectiveChoices(active, draftForEntry(active))
      : undefined
    const model =
      active?.catalog.origin !== 'unknown'
        ? active?.catalog.models.find((model) => model.id === effective?.model)
        : undefined
    const setByArguments =
      active?.textGeneration?.modelInArguments || active?.textGeneration?.effortInArguments
    const customLabel = t(
      'auto.components.settings.SourceControlAiActionRecipeDefaults.0740d30915',
      'Custom command'
    )
    const triggerLabel =
      props.agent === 'custom'
        ? customLabel
        : props.agent === null && props.defaultAgentLabel
          ? props.defaultAgentLabel
          : [
              setByArguments
                ? t('agentPicker.setByArguments', 'Set by your Arguments')
                : model?.label,
              active?.label,
              !setByArguments
                ? model?.efforts.find((effort) => effort.value === effective?.options?.effort)
                    ?.label
                : undefined
            ]
              .filter(Boolean)
              .join(' · ')
    const detectionLoading =
      Boolean(detectionTarget) &&
      detection.detectedIds === null &&
      !detection.detectionFailed &&
      !detection.needsServerUpdate
    const pickerModel = detectionLoading
      ? ({ state: 'loading', placeholderCount: 2 } as const)
      : ({ state: 'settled', rows: entries.flatMap((entry) => entry.rows), detection } as const)
    return (
      <AgentLaunchPicker
        {...{
          draftScope: props.draftScope,
          agent: activeAgent,
          disabled: props.disabled || !settings || Boolean(props.repoId && (!repo || !host)),
          entries,
          draftForEntry,
          triggerLabel: triggerLabel || t('settings.agents.defaultAgentTitle', 'Default agent'),
          model: pickerModel,
          onCatalogOpen: discovery.discover,
          onPick: (agent, draft, entry) => {
            const inherited = draft && props.agent === null && agent === activeAgent
            if (props.agent !== agent && !inherited) {
              props.onAgentChange(agent)
            }
            if (!draft || !entry || !draft.textChanges?.length) {
              return
            }
            const saved = saveSourceControlTextPickerDraft({
              source,
              repoAi,
              repoId: props.repoId,
              choice,
              agentArgs,
              operation,
              settings,
              agent,
              entry,
              draft,
              edits: props.draft.modelEdits,
              // The preview covers today's hosts; Save covers the hosts registered when it writes.
              hostKeys: props.repoId ? [hostKey] : registeredRepoTextModelHostKeys()
            })
            props.onChange?.(saved.choice, saved.agentArgs, saved.edits)
          },
          choices: [
            {
              id: 'default',
              label:
                props.defaultAgentLabel ??
                t(
                  'auto.components.settings.SourceControlAiActionRecipeDefaults.ee0e5c2a48',
                  'Use default agent'
                ),
              onSelect: () => props.onAgentChange('__default_agent__')
            },
            { id: 'custom', label: customLabel, onSelect: () => props.onAgentChange('custom') }
          ]
        }}
      />
    )
  },
  (a, b) =>
    shallow({ ...a, draft: undefined }, { ...b, draft: undefined }) && shallow(a.draft, b.draft)
)
