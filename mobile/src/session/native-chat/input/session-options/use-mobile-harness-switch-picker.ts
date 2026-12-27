import { isCodexFastId } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import {
  codexChatSpeed,
  codexLaunchOptions,
  codexSwitchSpeed,
  normalizeCodexSwitchSpeed,
  switchModelTier
} from '../../../../../../src/shared/native-chat/input/session-options/codex-chat-speed'
import { useCallback, useMemo } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { listedOptionValue } from '../../../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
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

function targetModelId(
  model: string | undefined,
  host: HostModelChoices | null,
  models: ReturnType<typeof agentPickerModels>
): string | undefined {
  return model ?? host?.seed?.model ?? models.find((m) => m.isDefault)?.id
}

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
  const modelId = targetModelId(p.model, host, models)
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
  const seed = !p.model ? host?.seed : undefined
  const speed = codexLaunchOptions(p.agent, codexChatSpeed(p) ?? {})
  const tier = speed.serviceTier ?? seed?.serviceTier
  for (const opt of agentPickerEntryOptions(entry, modelId, 'chat', tier)) {
    if (!TARGET_IDS.has(opt.id)) {
      continue
    }
    const seeded =
      opt.id === 'fastMode' && tier !== undefined
        ? String(tier === 'fast')
        : listedOptionValue(opt, seed?.[opt.id])
    const picked = opt.id === 'effort' ? p.effort : speed[opt.id]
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
        valueSource: picked !== undefined || speed.serviceTier !== undefined ? 'applied' : 'default'
      })
    } else if (opt.kind.choices.length > 0) {
      const { choices } = opt.kind
      const validChoice = (candidate: string | undefined): string | undefined =>
        candidate !== undefined && choices.some((choice) => choice.value === candidate)
          ? candidate
          : undefined
      const validPicked = validChoice(listedOptionValue(opt, picked))
      const currentValue =
        validPicked ?? validChoice(seeded) ?? (opt.kind.defaultValue || undefined)
      descriptors.push({
        ...base,
        kind: {
          type: 'select',
          currentValue,
          choices: opt.kind.choices.map(({ value, label, description }) => ({
            value,
            label,
            ...(description && { description })
          }))
        },
        valueSource: validPicked !== undefined ? 'applied' : currentValue ? 'default' : 'unknown'
      })
    }
  }
  return { descriptors, modelLabel }
}

function applySwitchSpeedSeed(
  options: Record<string, string>,
  host: HostModelChoices | null,
  key: string,
  value: SessionOptionValue
) {
  const seeded = !!options.seededSpeed && options.seededSpeed === options.serviceTier
  delete options.seededSpeed
  if (seeded) {
    delete options.serviceTier
  }
  if (options.serviceTier || (options.model && !seeded) || (key !== 'model' && key !== 'effort')) {
    return
  }
  const model = key === 'model' ? value : options.model
  const { model: base, serviceTier: tier, seededSpeed } = host?.seed ?? {}
  const scoped = !model || (seeded && model === base)
  const inherits = !base || host?.inheritsChatSpeed
  if (tier && (scoped || (inherits && (tier === 'fast' || tier === 'default')))) {
    options.serviceTier = tier
    const portable = base && tier === 'fast'
    return !!seededSpeed || (scoped && (!inherits || (!portable && isCodexFastId(tier))))
  }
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
  const options = {
    ...codexLaunchOptions(pending.agent, harnessSwitch.pickedTargetSelection?.options ?? {})
  }
  const entry = host ? targetEntry(pending.agent, host.catalog) : null
  const models = entry ? agentPickerModels(entry, 'chat') : []
  const active = targetModelId(options.model, host, models)
  const seeded =
    pending.agent === 'codex' && applySwitchSpeedSeed(options, host, descriptorId, value)
  if (descriptorId === 'model') {
    if (pending.agent === 'codex' && active && options.serviceTier) {
      options.serviceTier = switchModelTier(models, active, String(value), options.serviceTier)
    }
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
      // Keep the guard through pruning so an unavailable Fast becomes an explicit Standard.
      const keep = current === 'default' || (!next && isCodexFastId(current))
      if (id === 'serviceTier' && pending.agent === 'codex' && keep) {
        continue
      }
      const mapped = next && listedOptionValue(next, current)
      if (
        !next ||
        (next.kind.type === 'select' &&
          !next.kind.choices.some((choice) => choice.value === mapped))
      ) {
        delete options[id]
      } else if (mapped) {
        options[id] = mapped
      }
    }
  } else {
    options[descriptorId] = typeof value === 'boolean' ? String(value) : value
  }
  const activeId = options.model ?? active
  if (pending.agent === 'codex') {
    normalizeCodexSwitchSpeed(options, host?.catalog, activeId, options.fastMode)
    if (seeded && options.serviceTier) {
      options.seededSpeed = options.serviceTier
    }
  }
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
  const seeded = !!harnessSwitch.pickedTargetSelection?.options?.seededSpeed
  const host = useHostTargetModelChoices(client, connected, {
    agent: targetAgent,
    worktree: harnessSwitchTargetWorktree(worktreeId),
    scopeKey: `${hostId}\n${worktreeId}\n${targetAgent ?? ''}`,
    refreshSeed: targetAgent === 'codex' && sheetOpen && (!pendingSwitch?.model || seeded),
    pickedModel: pendingSwitch?.model,
    supportsEffortDiscovery:
      hostCapabilities?.includes(AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY) === true
  })
  const disabled = unavailableReason !== null || harnessSwitch.switching || !!host?.refreshing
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
      if (host?.refreshing) {
        return false
      }
      const p = buildTargetSwitchPatch({ harnessSwitch, host, descriptorId: id, value })
      const perm = harnessSwitch.pickedTargetSelection?.permissionMode
      const speed =
        p && (id === 'serviceTier' || id === 'fastMode')
          ? codexSwitchSpeed(p.agent, p.options, host?.catalog, host?.seed?.model)
          : undefined
      return p ? harnessSwitch.switchTo(p.agent, p.options, p.modelLabel, perm, speed) : false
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
