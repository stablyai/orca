import { useCallback, useMemo } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { listedModelDescribing } from '../../../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { isTuiAgent } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { keptSetupCatalog } from '../../../../../../src/shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '../../../../../../src/shared/agent-launch/picker/agent-launch-picker-catalog'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  AGENT_DEFAULT_EFFORT,
  ULTRACODE_DEFAULT_EFFORT
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-effort-levels'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  useHostTargetModelChoices,
  type HostModelChoices
} from '../../../../bots/settings/use-bot-model-choices'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileAgentLaunchQueries } from '../../../agent-launch/mobile-agent-launch-queries'
import { newTabAgentOptionsFrom } from '../../../agent-launch/mobile-new-tab-agent-loader'
import { useMobileNewTabChatAvailability } from '../../../agent-launch/mobile-workspace-chat-availability-query'
import { isFloatingWorkspaceWorktreeId } from '../../../floating-workspace'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import { useMobileRegisteredAgentsState } from '../../agent-session/use-mobile-registered-agent'

const TARGET_IDS = new Set(['effort', 'fastMode', 'serviceTier'])
export type MobileHarnessSwitchAgentOption = { agent: string; label: string }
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
}

export function harnessSwitchTargetWorktree(worktreeId: string): string | undefined {
  if (
    !worktreeId ||
    isFloatingWorkspaceWorktreeId(worktreeId) ||
    worktreeId.startsWith('shared:')
  ) {
    return undefined
  }
  return worktreeId.startsWith('id:') ? worktreeId : `id:${worktreeId}`
}

const targetEntry = (agent: string, catalog: AgentSessionModelCatalogResult) =>
  isTuiAgent(agent)
    ? {
        agent,
        catalog: keptSetupCatalog(agent, catalog),
        defaultSurface: 'chat' as const,
        coherentCatalog: true,
        terminal: {}
      }
    : null

export function buildTargetSessionOptions(args: {
  pendingSwitch: MobileStructuredHarnessSwitch['pendingSwitch']
  host: HostModelChoices | null
  disabled: boolean
  modelRowLabel?: string
}): { descriptors: SessionOptionDescriptor[]; modelLabel: string | undefined } {
  const { pendingSwitch: p, host, disabled, modelRowLabel } = args
  const entry = p && host ? targetEntry(p.agent, host.catalog) : null
  if (!p || !entry) {
    return { descriptors: [], modelLabel: p?.modelLabel }
  }
  const models = agentPickerModels(entry, 'chat')
  const modelId = p.model ?? host?.seed?.model ?? models.find((m) => m.isDefault)?.id
  const modelLabel =
    (modelId ? listedModelDescribing(models, undefined, modelId)?.label : undefined) ?? p.modelLabel
  const descriptors: SessionOptionDescriptor[] =
    models.length > 0 || modelId
      ? [
          {
            id: 'model',
            label: modelRowLabel ?? '',
            category: 'model',
            transport: 'agent-session',
            settable: models.length > 0 && !disabled,
            valueSource: p.model ? 'applied' : modelId ? 'default' : 'unknown',
            kind: {
              type: 'select',
              currentValue: modelId,
              choices: models.map(({ id, label, description, isLegacy, hidden }) => ({
                value: id,
                label,
                ...(description && { description }),
                ...(isLegacy && { legacy: true as const }),
                ...(hidden && { hidden: true as const })
              }))
            }
          }
        ]
      : []
  for (const opt of agentPickerEntryOptions(entry, modelId, 'chat')) {
    if (!TARGET_IDS.has(opt.id)) {
      continue
    }
    const seeded = !p.model ? host?.seed?.[opt.id] : undefined
    const picked =
      opt.id === 'fastMode' ? p.fastMode : opt.id === 'effort' ? p.effort : p.serviceTier
    const base = {
      id: opt.id,
      label: opt.label,
      ...(opt.description && { description: opt.description }),
      category: opt.category,
      transport: 'agent-session' as const,
      settable: !disabled
    }
    if (opt.kind.type === 'boolean') {
      const currentValue =
        picked !== undefined
          ? picked === 'true'
          : seeded !== undefined
            ? seeded === 'true'
            : opt.kind.defaultValue
      descriptors.push({
        ...base,
        kind: { type: 'boolean', currentValue },
        valueSource: picked !== undefined ? 'applied' : 'default'
      })
    } else if (opt.kind.choices.length > 0) {
      const { choices } = opt.kind
      const validChoice = (candidate: string | undefined): string | undefined =>
        candidate !== undefined && choices.some((choice) => choice.value === candidate)
          ? candidate
          : undefined
      const agentLevel = opt.id === 'effort' && picked === AGENT_DEFAULT_EFFORT
      // The host's saved options were chosen too; only the listing's own default was not.
      const chosen = validChoice(picked) ?? (agentLevel ? undefined : validChoice(seeded))
      const defaultValue = opt.kind.defaultValue || undefined
      const currentValue = chosen ?? defaultValue
      descriptors.push({
        ...base,
        kind: {
          type: 'select',
          currentValue,
          ...(chosen === ULTRACODE_DEFAULT_EFFORT ? { inheritedValue: defaultValue } : {}),
          choices: opt.kind.choices.map(({ value, label, description }) => ({
            value,
            label,
            ...(description && { description })
          }))
        },
        valueSource: chosen !== undefined ? 'applied' : currentValue ? 'default' : 'unknown'
      })
    }
  }
  return { descriptors, modelLabel }
}

export function buildTargetSwitchPatch(args: {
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
      if (!nextOptions || current === undefined) {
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
  const keep = descriptorId === 'model' ? undefined : harnessSwitch
  const modelLabel =
    keep?.pickedModelLabel ??
    (activeId ? listedModelDescribing(models, undefined, activeId)?.label : undefined) ??
    keep?.targetModelLabel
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
  const registered = useMobileRegisteredAgentsState(client, canQuery)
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
    const seen = new Set<string>()
    const add = (agent: string, label?: string) => {
      if (agent && !seen.has(agent)) {
        seen.add(agent)
        rows.push({ agent, label: label ?? mobileTuiAgentLabel(agent) })
      }
    }
    if (registered.rows && detected && settings.data) {
      const chatAgents = new Set(registered.rows.map((r) => r.agent))
      const ids = availableChatAgents
        ? [...detected.detectedAgents, ...availableChatAgents]
        : detected.detectedAgents
      for (const opt of newTabAgentOptionsFrom(settings.data.settings, ids)) {
        if (chatAgents.has(opt.agent)) {
          add(opt.agent, opt.label)
        }
      }
    }
    if (activeAgent && !seen.has(activeAgent)) {
      rows.unshift({ agent: activeAgent, label: mobileTuiAgentLabel(activeAgent) })
      seen.add(activeAgent)
    }
    if (selectedAgent) {
      add(selectedAgent)
    }
    return rows
  }, [activeAgent, availableChatAgents, detected, registered.rows, selectedAgent, settings.data])

  const targetAgent =
    pendingSwitch && unavailableReason === null && pendingSwitch.agent !== activeAgent
      ? pendingSwitch.agent
      : null
  const host = useHostTargetModelChoices(client, connected, {
    agent: targetAgent,
    worktree: harnessSwitchTargetWorktree(worktreeId),
    scopeKey: `${hostId}\n${worktreeId}\n${targetAgent ?? ''}`,
    pickedModel: pendingSwitch?.model,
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
      setTargetOption
    }),
    [agents, inventoryFailed, retryInventory, setTargetOption, targetDescriptors, targetModelLabel]
  )
}
