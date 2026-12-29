import type {
  TextModelChange,
  TextActionPickerProps
} from './source-control-text-action-picker-props'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { shallow, useShallow } from '@/store/shallow'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { useTranslate } from '@/i18n/use-translate'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  getCommitMessageAgentCapability,
  isCustomAgentId,
  resolveCommitMessageAgentChoice
} from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  getDiscoveredModels,
  getTextGenerationModels,
  readSourceControlAiModelChoiceForHost,
  resolveThinkingLevel,
  withSavedPlainModel
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import { normalizeSourceControlAiSettings } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { projectSourceControlAiToLegacyCommitMessageAi } from '../../../../../../shared/source-control/ai/settings/source-control-ai-legacy-projection'
import { resolveSourceControlAiActionModelDefault } from '../../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { saveSourceControlTextPickerDraft } from './source-control-text-action-picker-save'
import { registeredRepoTextModelHostKeys } from './source-control-text-action-model-replay'

import { useTextActionModelDiscovery } from './use-text-action-model-discovery'
import { textActionModelDiscoveryHostKey } from './text-action-model-discovery-key'
import { textActionPickerEntryView } from './source-control-text-action-picker-entries'
import {
  AI_TEXT_ACTION_IDS,
  isGlobalAiTextAction
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import {
  agentPickerDraft,
  agentPickerEffectiveChoices,
  type AgentPickerEntry,
  type AgentPickerDraft
} from '../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { useCommitMessagePickerDetection } from '@/components/feature-wall/commit-pr-settings/ai-commit-pr-picker'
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
  return (
    <TextActionPicker
      {...props}
      onAgentChange={onAgentChange}
      onChange={onChange}
      // Keep discovery writes bound to the originating render/host so switching between local and remote hosts never crosses catalogs (#72122).
      writeSourceControlAiSettings={props.writeSourceControlAiSettings}
    />
  )
}

const TextActionPicker = memo(
  function TextActionPicker(props: TextActionPickerProps) {
    const t = useTranslate()
    useUiLanguageRevision()
    const settings = useAppStoreFields(
      ['settings'],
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
    const repo = useAppStoreKey('repos', (repos) =>
      repoId ? getIndexedReposById(repos, repoId)[0] : undefined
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
    const executionHostId = repo
      ? getRepoExecutionHostId(repo)
      : props.remoteEnvironmentId
        ? toRuntimeExecutionHostId(props.remoteEnvironmentId)
        : 'local'
    const host = parseRoutableExecutionHostId(executionHostId)
    const discoveryCatalog = props.modelDiscoveryCatalog ?? 'this-device'
    const hostKey = textActionModelDiscoveryHostKey({
      repo,
      remoteEnvironmentId: props.remoteEnvironmentId,
      catalog: discoveryCatalog
    })
    const scope = props.repoId ? 'repo' : 'global'
    const [menuOpen, setMenuOpen] = useState(false)
    const discovery = useTextActionModelDiscovery(
      hostKey,
      props.repoId,
      props.writeSourceControlAiSettings,
      props.remoteEnvironmentId,
      source,
      discoveryCatalog
    )
    const { hiddenOmpModelIds } = discovery
    const choice = props.draft.modelChoice
    const defaultAgent =
      props.remoteEnvironmentId && props.hostDefaultTuiAgent !== undefined
        ? props.hostDefaultTuiAgent
        : settings?.defaultTuiAgent
    const disabledAgents =
      props.remoteEnvironmentId && props.hostDisabledTuiAgents !== undefined
        ? props.hostDisabledTuiAgents
        : settings?.disabledTuiAgents
    const legacy = discoveryCatalog === 'host' ? undefined : settings?.commitMessageAi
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
      return getAgentCatalogForAction(operation, null).flatMap((agent): AgentPickerEntry[] => {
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
          [readSourceControlAiModelChoiceForHost(choice, hostKey, agent.id), params?.model]
            .reduce(
              (listed, savedId) => withSavedPlainModel(listed, agent.id, savedId),
              getTextGenerationModels(capability.models, source, legacy, hostKey, agent.id)
            )
            .map((model) => [model.id, model])
        )
        const effortByModel = Object.fromEntries(
          [...models.values()].map((model) => [
            model.id,
            resolveThinkingLevel({
              model,
              source: ownSource,
              legacy,
              repoOverrides: ownRepo,
              operation,
              agentId: agent.id
            })
          ])
        )
        return [
          {
            agent: agent.id,
            label: agent.label,
            rows: [{ agent: agent.id, kind: 'cli' }],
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
                ...(agent.id === 'omp' && hiddenOmpModelIds.has(model.id)
                  ? { hidden: true as const }
                  : {}),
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
                  operation,
                  agentId: agent.id
                })
              }))
            }
          }
        ]
      })
    }, [source, repoAi, operation, scope, hostKey, choice, defaultAgent, legacy, hiddenOmpModelIds])
    const agentArgs = props.draft.agentArgs ?? ''
    const ownerKey = JSON.stringify([
      operation,
      hostKey,
      props.remoteEnvironmentId ?? null,
      agentArgs
    ])
    const { entries: detectedEntries, model: pickerModel } = useCommitMessagePickerDetection(
      catalogEntries,
      host?.id,
      menuOpen && !(props.repoId && (!repo || !host)),
      props.remoteEnvironmentId ? disabledAgents : undefined
    )
    const entries = detectedEntries.map((entry) =>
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
    const activeAgent =
      operation === 'promptRewrite' && props.agent === null
        ? null
        : resolvedAgent && !isCustomAgentId(resolvedAgent)
          ? resolvedAgent
          : null
    const active = entries.find((entry) => entry.agent === activeAgent)
    const activeDraft = active ? draftForEntry(active) : undefined
    const effective =
      active && activeDraft ? agentPickerEffectiveChoices(active, activeDraft) : undefined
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
    const effortLabel = model?.efforts.find(
      (effort) => effort.value === effective?.options?.effort
    )?.label
    const draftEffort = choice?.selectedThinkingByModel?.[effective?.model ?? '']
    // The followed agent's draft pick, shown only where the owner says following runs it.
    const followedPick =
      activeAgent &&
      props.defaultAgentRunsPick?.(activeAgent) &&
      (activeDraft?.choices.model || (draftEffort && draftEffort === effective?.options?.effort))
        ? [model?.label, effortLabel]
        : []
    const triggerLabel =
      props.agent === 'custom'
        ? customLabel
        : props.agent === null && props.defaultAgentLabel
          ? [props.defaultAgentLabel, ...followedPick].filter(Boolean).join(' · ')
          : [
              setByArguments
                ? t('agentPicker.setByArguments', 'Set by your Arguments')
                : model?.label,
              active?.label,
              !setByArguments ? effortLabel : undefined
            ]
              .filter(Boolean)
              .join(' · ')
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
          onOpenChange: setMenuOpen,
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
              // Save covers these hosts plus any registered when it writes.
              hostKeys: props.repoId
                ? [hostKey]
                : discoveryCatalog === 'host'
                  ? []
                  : [hostKey, ...registeredRepoTextModelHostKeys()]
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
