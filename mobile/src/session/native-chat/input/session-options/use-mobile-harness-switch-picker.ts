import { useCallback, useMemo, useState } from 'react'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { listedModelDescribing } from '#shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '#shared/agent-launch/picker/agent-launch-picker-catalog'
import type {
  ModelListDemand,
  SessionOptionDescriptor,
  SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import { useMobileAgentHostScope } from '../../../../agents/mobile-agent-host-context'
import { useMobileTuiAgentLabels } from '../../../../agents/use-mobile-tui-agent-label'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  useHostTargetModelChoices,
  type HostModelChoices
} from '../../../../bots/settings/use-bot-model-choices'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileAgentLaunchQueries } from '../../../agent-launch/mobile-agent-launch-queries'
import {
  buildMobileCustomChatAgentOptions,
  type MobileNewTabAgentOption
} from '../../../agent-launch/mobile-new-tab-agent-options'
import { newTabAgentOptionsFrom } from '../../../agent-launch/mobile-new-tab-agent-loader'
import { useMobileNewTabChatAvailability } from '../../../agent-launch/mobile-workspace-chat-availability-query'
import { isFloatingWorkspaceWorktreeId } from '../../../floating-workspace'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import { buildTargetSessionOptions, TARGET_IDS, targetEntry } from './target-session-options'
import { useMobileRegisteredAgentsState } from '../../agent-session/use-mobile-registered-agent'

export type MobileHarnessSwitchAgentOption = Pick<
  MobileNewTabAgentOption,
  'agent' | 'label' | 'custom' | 'iconUrl' | 'iconMonochrome'
>
export type MobileHarnessSwitchPickerContext = {
  client: RpcClient | null
  hostId: string
  worktreeId: string
  connected: boolean
  hostCapabilities?: readonly string[] | null
}
export type MobileHarnessSwitchPickerData = {
  agents: readonly MobileHarnessSwitchAgentOption[]
  inventoryFailed: boolean
  retryInventory: () => void
  targetDescriptors: SessionOptionDescriptor[]
  targetModelLabel?: string
  setTargetOption: (id: string, value: SessionOptionValue) => Promise<boolean>
  /** Reads the picked agent's lists again. */
  demandTargetCatalog: (demand?: ModelListDemand) => void
}

function harnessSwitchTargetWorktree(worktreeId: string): string | undefined {
  if (
    !worktreeId ||
    isFloatingWorkspaceWorktreeId(worktreeId) ||
    worktreeId.startsWith('shared:')
  ) {
    return undefined
  }
  return worktreeId.startsWith('id:') ? worktreeId : `id:${worktreeId}`
}

function buildTargetSwitchPatch(args: {
  harnessSwitch: MobileStructuredHarnessSwitch
  host: HostModelChoices | null
  descriptorId: string
  value: SessionOptionValue
}): { agent: string; options: Record<string, string>; modelLabel?: string } | null {
  const { harnessSwitch, host, descriptorId, value } = args
  const pending = harnessSwitch.pendingSwitch
  if (!pending) {
    return null
  }
  const options: Record<string, string> = { ...harnessSwitch.pickedTargetSelection?.options }
  const entry = host ? targetEntry(pending.agent, host.catalog) : null
  const models = entry ? agentPickerModels(entry, 'chat') : []
  if (descriptorId === 'model') {
    options.model = String(value)
    const nextOptions = entry
      ? new Map(agentPickerEntryOptions(entry, options.model, 'chat').map((o) => [o.id, o]))
      : null
    for (const id of TARGET_IDS) {
      const current = options[id]
      // A size outlives the model it was picked on: it runs, and shows, only where listed.
      if (!nextOptions || current === undefined || id === 'contextWindow') {
        continue
      }
      const next = nextOptions.get(id)
      if (
        !next ||
        (next.kind.type === 'select' &&
          !next.kind.choices.some((choice) => choice.value === current))
      ) {
        delete options[id]
      }
    }
  } else {
    options[descriptorId] = typeof value === 'boolean' ? String(value) : value
  }
  const activeId = options.model ?? host?.seed?.model ?? models.find((m) => m.isDefault)?.id
  const listed = activeId ? listedModelDescribing(models, undefined, activeId) : undefined
  // An omitted tier inherits the CLI's Fast default even when this model shows Standard.
  if (
    pending.agent === 'codex' &&
    descriptorId === 'model' &&
    !options.serviceTier &&
    !options.fastMode &&
    listed?.serviceTiers?.length &&
    !listed.defaultFastMode &&
    models.some((row) => row.defaultFastMode)
  ) {
    options.serviceTier = 'default'
  }
  const keep = descriptorId === 'model' ? undefined : harnessSwitch
  const modelLabel = keep?.pickedModelLabel ?? listed?.label ?? keep?.targetModelLabel
  return { agent: pending.agent, options, ...(modelLabel && { modelLabel }) }
}

export function useMobileHarnessSwitchPicker(args: {
  harnessSwitch: MobileStructuredHarnessSwitch
  context: MobileHarnessSwitchPickerContext
  sheetOpen: boolean
}): MobileHarnessSwitchPickerData {
  const { harnessSwitch, context, sheetOpen } = args
  const t = useMobileTranslation()
  const modelRowLabel = t('chat.sessionOptionCopy.model', 'Model')
  const { client, hostId, worktreeId, connected, hostCapabilities } = context
  const contextHost = useMobileAgentHostScope()
  const agentLabel = useMobileTuiAgentLabels(client?.getHostScope?.() ?? contextHost ?? hostId)
  const { activeAgent, selectedAgent, pendingSwitch, unavailableReason } = harnessSwitch
  const canQuery = Boolean(activeAgent && client && connected && sheetOpen)
  const { detection, settings, target } = useMobileAgentLaunchQueries({
    hostId,
    client,
    worktreeId,
    hostCapabilities,
    enabled: canQuery,
    observeLoaded: sheetOpen
  })
  const registered = useMobileRegisteredAgentsState(client, canQuery, {
    refreshOnReopen: true
  })
  const detected = detection.data?.kind === 'detected' ? detection.data : null
  const { availableChatAgents } = useMobileNewTabChatAvailability({
    client,
    connected,
    open: canQuery,
    hostId,
    hostCapabilities,
    structuredHost:
      hostCapabilities?.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY) === true,
    allowChatOnly: true,
    worktreeId,
    target,
    detectedReady: detected !== null,
    detectionSettled: detected !== null && !detection.isFetching,
    detectedRepo: detected?.repo ?? null,
    detectionError: detection.isError,
    settingsData: settings.data?.settings,
    hasSettings: Boolean(settings.data),
    onWakeRelayedHost: () => void detection.refetch({ cancelRefetch: false })
  })

  const agents = useMemo<MobileHarnessSwitchAgentOption[]>(() => {
    const rows: MobileHarnessSwitchAgentOption[] = []
    if (registered.rows && detected && settings.data) {
      const chatAgents = new Set(registered.rows.map((r) => r.agent))
      const ids = availableChatAgents
        ? [...detected.detectedAgents, ...availableChatAgents]
        : detected.detectedAgents
      rows.push(
        ...newTabAgentOptionsFrom(settings.data.settings, ids).filter((opt) =>
          chatAgents.has(opt.agent)
        ),
        ...buildMobileCustomChatAgentOptions(availableChatAgents, registered.rows)
      )
    }
    // The chat's own agents stay listed, named as the computer names them, while it can't offer them.
    const named = (agent: string): MobileHarnessSwitchAgentOption =>
      buildMobileCustomChatAgentOptions([agent], registered.rows)[0] ?? {
        agent,
        label: agentLabel(agent)
      }
    if (activeAgent && !rows.some((row) => row.agent === activeAgent)) {
      rows.unshift(named(activeAgent))
    }
    if (selectedAgent && !rows.some((row) => row.agent === selectedAgent)) {
      rows.push(named(selectedAgent))
    }
    return rows
  }, [
    activeAgent,
    agentLabel,
    availableChatAgents,
    detected,
    registered.rows,
    selectedAgent,
    settings.data
  ])

  const targetAgent =
    pendingSwitch && unavailableReason === null && pendingSwitch.agent !== activeAgent
      ? pendingSwitch.agent
      : null
  const [demand, demandTargetCatalog] = useState<ModelListDemand>()
  const host = useHostTargetModelChoices(client, connected, {
    agent: targetAgent,
    worktree: harnessSwitchTargetWorktree(worktreeId),
    scopeKey: `${hostId}\n${worktreeId}\n${targetAgent ?? ''}`,
    pickedModel: pendingSwitch?.model,
    demand,
    // A model-less Codex switch uses the CLI default, not the new-chat seed.
    catalogOnly: targetAgent === 'codex',
    supportsEffortDiscovery:
      hostCapabilities?.includes(AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY) === true
  })
  const disabled = unavailableReason !== null || harnessSwitch.switching
  const { descriptors: targetDescriptors, modelLabel: targetModelLabel } = useMemo(
    () => buildTargetSessionOptions({ pendingSwitch, host, disabled, modelRowLabel }),
    [disabled, host, modelRowLabel, pendingSwitch]
  )
  const retryRegistered = registered.retry
  const retryInventory = useCallback(() => {
    void detection.refetch()
    void settings.refetch()
    retryRegistered()
  }, [detection, retryRegistered, settings])
  const setTargetOption = useCallback(
    async (id: string, value: SessionOptionValue) => {
      const p = buildTargetSwitchPatch({ harnessSwitch, host, descriptorId: id, value })
      const perm = harnessSwitch.pickedTargetSelection?.permissionMode
      return p ? harnessSwitch.switchTo(p.agent, p.options, p.modelLabel, perm) : false
    },
    [harnessSwitch, host]
  )
  const inventoryFailed =
    canQuery &&
    unavailableReason === null &&
    (detection.isError || settings.isError || registered.failed)
  return useMemo(
    () => ({
      agents,
      inventoryFailed,
      retryInventory,
      targetDescriptors,
      targetModelLabel,
      setTargetOption,
      demandTargetCatalog
    }),
    [agents, inventoryFailed, retryInventory, setTargetOption, targetDescriptors, targetModelLabel]
  )
}
