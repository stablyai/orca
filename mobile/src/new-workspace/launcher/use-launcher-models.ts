import { useMemo, useState } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../../src/shared/agent-session/agent-session-wire'
import type { AgentPickerEntry } from '../../../../src/shared/agent-launch/picker/agent-launch-picker'
import { keptSetupCatalog } from '../../../../src/shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { agentPickerModels } from '../../../../src/shared/agent-launch/picker/agent-launch-picker-catalog'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { SessionOptionDescriptor } from '../../../../src/shared/native-chat/input/native-chat-session-options'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostModelCatalogs } from '../../session/native-chat/input/session-options/mobile-host-model-catalog-query'
import { buildTargetSessionOptions } from '../../session/native-chat/input/session-options/target-session-options'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'

type Picked = { agent: string; model?: string; modelLabel?: string; effort?: string }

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
    coherentCatalog: true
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
  client: RpcClient | null
  executionHostId: ExecutionHostId
  savedModelLists: boolean | undefined
  agents: readonly NewWorktreeAgentOption[]
  selectedAgent: NewWorktreeAgentOption
  createsWorktree: boolean
  /** Every agent's models are read while the picker is open, and the picked agent's from then on. */
  browsing: boolean
}) {
  const t = useMobileTranslation()
  const { agents, browsing, createsWorktree, selectedAgent } = args
  const [held, setHeld] = useState<Picked | null>(null)
  // Options belong to their agent: one picked another way starts on its own defaults.
  const picked = held?.agent === selectedAgent.id ? held : null
  // Nothing shows a model until the picker has been opened.
  const [browsed, setBrowsed] = useState(false)
  if (browsing && !browsed) {
    setBrowsed(true)
  }
  const listed = useMemo(
    () =>
      // While another project's agents are still being found, the picked one is missing from them.
      (!browsing
        ? browsed
          ? [selectedAgent]
          : []
        : agents.some(({ id }) => id === selectedAgent.id)
          ? agents
          : [...agents, selectedAgent]
      ).flatMap(({ id, label }) =>
        // The host refuses an OpenCode choice on a launch that also makes the worktree.
        isTuiAgent(id) && !(createsWorktree && id === 'opencode') ? [{ id, label }] : []
      ),
    [agents, browsed, browsing, createsWorktree, selectedAgent]
  )
  const ids = useMemo(() => listed.map(({ id }) => id), [listed])
  const hostLists = useHostModelCatalogs({
    hostId: args.hostId,
    client: args.client,
    exec: args.executionHostId,
    agents: ids,
    savedOnly: args.savedModelLists
  })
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
  const confirming = picked?.model !== undefined && !listsModel && list?.pending === true
  const catalog = list?.entry.catalog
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
              effort: picked?.effort
            },
            host: { catalog, seed: undefined },
            disabled: false,
            modelRowLabel
          })
            .descriptors.filter(({ id }) => id === 'model' || id === 'effort')
            .map(withoutGuessedEffort)
        : [],
    [catalog, confirming, listsModel, modelRowLabel, picked, selectedAgent.id]
  )
  const applied = (id: string) => {
    const option = options.find((candidate) => candidate.id === id)
    return option?.valueSource === 'applied' && option.kind.type === 'select'
      ? option.kind.choices.find(
          ({ value }) => value === picked?.[id === 'model' ? 'model' : 'effort']
        )
      : undefined
  }
  const model = applied('model')
  const effort = applied('effort')
  const modelId = model?.value
  const effortId = effort?.value
  const sessionOptions = useMemo(
    () =>
      modelId || effortId
        ? { ...(modelId ? { model: modelId } : {}), ...(effortId ? { effort: effortId } : {}) }
        : undefined,
    [effortId, modelId]
  )
  return {
    /** Each installed agent with the models it offers here. */
    lists,
    /** The picked agent's options, as the chat's own rows. */
    options,
    /** Undefined while the agent's own default runs. */
    model,
    effort,
    /** A picked model's name while its computer is still being asked for its list. */
    confirmingLabel: confirming ? (picked.modelLabel ?? picked.model) : undefined,
    sessionOptions,
    /** Another model keeps the effort already picked, if it has it. */
    pick: (agent: string, next?: string, nextEffort?: string) =>
      setHeld((current) => ({
        agent,
        model: next,
        modelLabel: lists
          .find(({ entry }) => entry.agent === agent)
          ?.models.find(({ id }) => id === next)?.label,
        effort: nextEffort ?? (current?.agent === agent ? current.effort : undefined)
      })),
    pickEffort: (next: string | undefined) =>
      setHeld((current) => ({
        ...(current?.agent === selectedAgent.id ? current : {}),
        agent: selectedAgent.id,
        effort: next
      }))
  }
}

export type LauncherModels = ReturnType<typeof useLauncherModels>
