import {
  AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_OPENCODE2_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_ANTIGRAVITY_LISTED_EFFORT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LAST_PICK_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { nativeChatPreferenceFor } from '../../../../src/shared/agent-launch/choices/structured-native-chat-launch-route'
import { getAgentSessionOptionLaunchCatalog } from '../../../../src/shared/agent-session/options/agent-session-option-catalog'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { loadPhoneAgentSurface } from '../../storage/session-view-preferences'
import { nativeChatDefaultsOf } from '../../session/agent-launch/mobile-agent-launch-queries'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { readAgentChoice, type LauncherAgentChoice } from './launcher-last-choice'
import type { useLauncherDraft } from './use-launcher-draft'
import type { AgentSessionModelCatalogResult } from '../../../../src/shared/agent-session/agent-session-wire'
import type { AgentPickerEntry } from '../../../../src/shared/agent-launch/picker/agent-launch-picker'
import { keptSetupCatalog } from '../../../../src/shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { agentPickerModels } from '../../../../src/shared/agent-launch/picker/agent-launch-picker-catalog'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import type { SessionOptionDescriptor } from '../../../../src/shared/native-chat/input/native-chat-session-options'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostModelCatalogs } from '../../session/native-chat/input/session-options/mobile-host-model-catalog-query'
import { useNewChatSeed } from '../../session/native-chat/input/session-options/mobile-new-chat-seed-query'
import { buildTargetSessionOptions } from '../../session/native-chat/input/session-options/target-session-options'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'

const modelCapability: Partial<Record<TuiAgent, string>> = {
  pi: AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY,
  dsh: AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY,
  opencode2: AGENT_LAUNCH_OPENCODE2_MODEL_RUNTIME_CAPABILITY
}

function pickerEntry(
  agent: TuiAgent,
  label: string,
  catalog: AgentSessionModelCatalogResult
): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [],
    surfaces: ['chat', 'terminal'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: keptSetupCatalog(agent, catalog),
    coherentCatalog: true,
    ownProviders: true
  }
}

// With no model named, the built-in list's usual level is a guess at the agent's own.
function withoutGuessedEffort(
  option: SessionOptionDescriptor,
  _index: number,
  all: readonly SessionOptionDescriptor[]
): SessionOptionDescriptor {
  const modelNamed = all.some(({ id, valueSource }) => id === 'model' && valueSource !== 'unknown')
  return option.id === 'effort' &&
    option.valueSource === 'default' &&
    option.kind.type === 'select' &&
    !modelNamed
    ? { ...option, valueSource: 'unknown', kind: { ...option.kind, currentValue: undefined } }
    : option
}

/** The models each installed agent offers, and the options picked for this launch. */
export function useLauncherModels(args: {
  hostId: string | undefined
  draft: Pick<ReturnType<typeof useLauncherDraft>, 'agentChoice' | 'setAgentChoice'>
  client: RpcClient | null
  executionHostId: ExecutionHostId
  settingsPending: boolean
  hostSettings: unknown
  capabilities: readonly string[] | undefined
  savedModelLists: boolean | undefined
  agents: readonly NewWorktreeAgentOption[]
  selectedAgent: NewWorktreeAgentOption
  createsWorktree: boolean
  /** The workspace, or the project a new one is made in. */
  startsIn: string | undefined
  /** Every agent's models are read while the picker is open, and the picked agent's from then on. */
  browsing: boolean
}) {
  const t = useMobileTranslation()
  const { agents, browsing, createsWorktree, selectedAgent } = args
  const { agentChoice, setAgentChoice } = args.draft
  const held = useMemo(() => readAgentChoice(agentChoice), [agentChoice])
  const setHeld = (next: (current: LauncherAgentChoice | null) => LauncherAgentChoice) =>
    setAgentChoice((current) => JSON.stringify(next(readAgentChoice(current))))
  // Options belong to their agent: one picked another way starts on its own defaults.
  const picked = held?.agent === selectedAgent.id ? held : null
  // Nothing shows a model until one is picked or the picker has been opened.
  const [opened, setOpened] = useState(false)
  if (browsing && !opened) {
    setOpened(true)
  }
  const [searching, setSearching] = useState(false)
  if (searching && !browsing) {
    setSearching(false)
  }
  const hasPick = Boolean(picked?.model || picked?.effort || picked?.contextWindow)
  const browsed = opened || hasPick
  const { capabilities, hostSettings, executionHostId } = args
  const [surface, setSurface] = useState<'chat' | 'terminal' | null>()
  useEffect(() => {
    let current = true
    void loadPhoneAgentSurface().then((value) => {
      if (current) {
        setSurface(value)
      }
    })
    return () => {
      current = false
    }
  }, [])
  const opensChat = useCallback(
    (agent: TuiAgent) => {
      const defaults = nativeChatDefaultsOf(hostSettings)
      return surface === null
        ? defaults === null || nativeChatPreferenceFor(defaults, agent)
        : surface === 'chat'
    },
    [hostSettings, surface]
  )
  const listed = useMemo(() => {
    const host = parseExecutionHostId(executionHostId)
    // A desktop's account catalog says nothing about a CLI installed on its SSH target.
    if (host?.kind !== 'local' && host?.kind !== 'runtime') {
      return []
    }
    const offersOptions = (agent: TuiAgent) => {
      if (createsWorktree && agent === 'opencode') {
        return false
      }
      const required = modelCapability[agent]
      if (required && !capabilities?.includes(required)) {
        return false
      }
      const catalog = getAgentSessionOptionLaunchCatalog(agent)
      const chatOnly = catalog?.supportsWorkerLaunchPreferences && !catalog.modelApply.launchArgs
      return !chatOnly || opensChat(agent)
    }
    return (
      // While another project's agents are still being found, the picked one is missing from them.
      (
        !browsing
          ? browsed
            ? [selectedAgent]
            : []
          : agents.some(({ id }) => id === selectedAgent.id)
            ? agents
            : [...agents, selectedAgent]
      ).flatMap(({ id, label }) => (isTuiAgent(id) && offersOptions(id) ? [{ id, label }] : []))
    )
  }, [
    agents,
    browsed,
    browsing,
    createsWorktree,
    selectedAgent,
    capabilities,
    executionHostId,
    opensChat
  ])
  const ids = useMemo(() => listed.map(({ id }) => id), [listed])
  const demandAgent =
    (browsing || hasPick) && listed.some(({ id }) => id === selectedAgent.id)
      ? selectedAgent.id
      : undefined
  const hostLists = useHostModelCatalogs({
    hostId: args.hostId,
    client: args.client,
    exec: args.executionHostId,
    agents: ids,
    savedOnly: args.savedModelLists,
    demandAgent,
    demandModel: picked?.model,
    searching
  })
  const antigravityEffort =
    capabilities?.includes(AGENT_LAUNCH_ANTIGRAVITY_LISTED_EFFORT_RUNTIME_CAPABILITY) === true
  const lists = useMemo(
    () =>
      listed.map(({ id, label }, index) => {
        const { catalog, pending } = hostLists[index] ?? {
          catalog: { origin: 'unknown' as const },
          pending: true
        }
        const entry = pickerEntry(id, label, catalog)
        return { entry, pending, models: agentPickerModels(entry, 'chat') }
      }),
    [hostLists, listed]
  )
  const list = lists.find(({ entry }) => entry.agent === selectedAgent.id)
  const listsModel = list?.models.some(({ id }) => id === picked?.model) === true
  // Starting now would drop the pick this computer has yet to confirm.
  const confirming =
    picked &&
    hasPick &&
    (capabilities === undefined ||
      list?.pending === true ||
      (!list && (surface === undefined || (surface === null && args.settingsPending))))
  const catalog = list?.entry.catalog
  const startsOnSeed =
    capabilities?.includes(AGENT_LAUNCH_LAST_PICK_RUNTIME_CAPABILITY) &&
    list !== undefined &&
    opensChat(list.entry.agent)
  const seed = useNewChatSeed({
    hostId: args.hostId,
    client: args.client,
    exec: executionHostId,
    agent: startsOnSeed ? list.entry.agent : undefined,
    worktree: args.startsIn
  })
  const modelRowLabel = t('chat.sessionOptionCopy.model', 'Model')
  const options = useMemo<readonly SessionOptionDescriptor[]>(
    () =>
      catalog
        ? buildTargetSessionOptions({
            pendingSwitch: {
              agent: selectedAgent.id,
              // A model this computer doesn't list is dropped, so what is sent is always what is shown.
              ...(listsModel || confirming
                ? { model: picked?.model, modelLabel: picked?.modelLabel }
                : {}),
              effort: picked?.effort,
              contextWindow: picked?.contextWindow
            },
            host: { catalog, seed },
            disabled: false,
            modelRowLabel
          })
            .descriptors.filter(
              ({ id }) =>
                id === 'model' ||
                // Only a chat takes a size; a terminal launch has nowhere to send it.
                (id === 'contextWindow' && list !== undefined && opensChat(list.entry.agent)) ||
                (id === 'effort' && (selectedAgent.id !== 'antigravity' || antigravityEffort))
            )
            .map(withoutGuessedEffort)
        : [],
    [
      antigravityEffort,
      catalog,
      confirming,
      list,
      listsModel,
      modelRowLabel,
      opensChat,
      picked,
      seed,
      selectedAgent.id
    ]
  )
  const applied = (id: 'model' | 'effort' | 'contextWindow') => {
    const option = options.find((candidate) => candidate.id === id)
    return option?.valueSource === 'applied' && option.kind.type === 'select'
      ? option.kind.choices.find(({ value }) => value === picked?.[id])
      : undefined
  }
  const model = applied('model')
  const effort = applied('effort')
  const modelId = model?.value
  const effortId = effort?.value
  const contextWindowId = applied('contextWindow')?.value
  const sessionOptions = useMemo(
    () =>
      modelId || effortId || contextWindowId
        ? {
            ...(modelId ? { model: modelId } : {}),
            ...(effortId ? { effort: effortId } : {}),
            ...(contextWindowId ? { contextWindow: contextWindowId } : {})
          }
        : undefined,
    [contextWindowId, effortId, modelId]
  )
  return {
    /** Each installed agent with the models it offers here. */
    lists,
    onSearch: () => setSearching(true),
    antigravityEffort,
    /** The picked agent's options, as the chat's own rows. */
    options,
    /** Undefined while the agent's own default runs. */
    model,
    effort,
    /** A picked model's name while its computer is still being asked for its list. */
    confirmingLabel: confirming
      ? (picked?.modelLabel ?? picked?.model ?? selectedAgent.label)
      : undefined,
    sessionOptions,
    /** Another model keeps the effort already picked, if it has it. */
    pick: (agent: NewWorktreeAgentOption['id'], next?: string, nextEffort?: string) =>
      setHeld((current) => ({
        agent,
        model: next,
        modelLabel: lists
          .find(({ entry }) => entry.agent === agent)
          ?.models.find(({ id }) => id === next)?.label,
        effort: nextEffort ?? (current?.agent === agent ? current.effort : undefined),
        contextWindow: current?.agent === agent ? current.contextWindow : undefined
      })),
    /** Keeps the agent already shown, with whatever is picked for it. */
    confirmAgent: () =>
      setHeld((current) =>
        current?.agent === selectedAgent.id ? current : { agent: selectedAgent.id }
      ),
    pickEffort: (next: string | undefined) =>
      setHeld((current) => ({
        ...(current?.agent === selectedAgent.id ? current : {}),
        agent: selectedAgent.id,
        effort: next
      })),
    pickContextWindow: (next: string | undefined) =>
      setHeld((current) => ({
        ...(current?.agent === selectedAgent.id ? current : {}),
        agent: selectedAgent.id,
        contextWindow: next
      }))
  }
}

export type LauncherModels = ReturnType<typeof useLauncherModels>
