import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { useShallow } from '@/store/shallow'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore
} from 'react'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import { getAgentSessionOptionCatalog } from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  takeNativeChatStatusReport,
  type NativeChatStatusReportMemory
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-status-session-options'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { sayNativeChatSessionOptionTranslated } from '../controls/native-chat-session-option-labels-text'
import {
  createNativeChatPtySessionOptions,
  type NativeChatPtySessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-pty-session-options'
import {
  dropNativeChatTurnHeldOptionPicks,
  holdNativeChatOptionPicksDuringTurns,
  type NativeChatTurnHeldOptionSurface
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-turn-held-option-surface'
import { toastSessionOptionUpdateFailure } from '../controls/native-chat-session-option-surface-call'
import type { NativeChatSessionOptionDispatchCommand } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-dispatch'
import {
  ensureNativeChatModelEnrichment,
  nativeChatModelListKey,
  readNativeChatEnrichedModels,
  subscribeNativeChatEnrichedModels
} from '../catalog/native-chat-session-option-enrichment'
import {
  resolveNativeChatModelDiscoveryContext,
  startNativeChatCatalogModelDiscovery,
  usesLocalHostModelCatalog
} from '../catalog/native-chat-session-option-discovery'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const EMPTY_SNAPSHOT: SessionOptionDescriptor[] = []
const getEmptySnapshot = (): SessionOptionDescriptor[] => EMPTY_SNAPSHOT

const heldPickScope = (agent: AgentType, ptyId: string): string => `${ptyId}\0${agent}`

// Kept across chat remounts, as on the phone: the same agent session repeating its model is not
// fresh evidence, and reapplying it would revert a newer pick.
const appliedReportByPty: NativeChatStatusReportMemory = new Map()

export function useNativeChatSessionOptions(args: {
  agent: AgentType
  terminalTabId: string
  targetPtyId: string | null
  dispatchCommand: NativeChatSessionOptionDispatchCommand
  onAgentPicker?: () => void
  /** The pane whose agent status reports the session's model and effort, as it does on the phone. */
  paneKey?: string
  isWorking: boolean
}): {
  surface: NativeChatTurnHeldOptionSurface | null
  snapshot: SessionOptionDescriptor[]
} {
  const { agent, terminalTabId, targetPtyId, dispatchCommand, onAgentPicker, paneKey, isWorking } =
    args
  const { reportedModel, reportingSessionId, reportedEffort, canSwitchOmpModel } =
    useAgentStatusSelector(
      targetPtyId ? paneKey : null,
      useShallow((entry) => ({
        reportedModel: entry?.model,
        reportingSessionId: entry?.providerSession?.id,
        reportedEffort: entry?.providerSession?.effort,
        canSwitchOmpModel: entry?.modelSwitchCommand === 'orca-model'
      }))
    )
  // Host discovery can resolve a reported id the seed families only matched by family.
  const [discoveredModelsRevision, setDiscoveredModelsRevision] = useState(0)
  const discoveryContext = useMemo(
    () => resolveNativeChatModelDiscoveryContext(terminalTabId),
    [terminalTabId]
  )
  const modelListKey = discoveryContext
    ? nativeChatModelListKey(agent, discoveryContext.hostKey, discoveryContext.runtime.worktreeId)
    : null
  const usesHostCatalog = discoveryContext
    ? usesLocalHostModelCatalog(agent, discoveryContext.runtime, discoveryContext.hostKey)
    : false
  const requestEnrichment = useCallback(
    (refreshOnDemand: boolean) => {
      if (!discoveryContext || modelListKey === null) {
        return
      }
      ensureNativeChatModelEnrichment({
        agent,
        hostKey: modelListKey,
        usesHostCatalog,
        refreshOnDemand,
        discover: (callbacks) =>
          startNativeChatCatalogModelDiscovery(
            agent,
            discoveryContext.runtime,
            discoveryContext.hostKey,
            callbacks
          )
      })
    },
    [agent, discoveryContext, modelListKey, usesHostCatalog]
  )
  const surface = useMemo(() => {
    // Chat attaches after startup is queued, so a draft picker could no longer change its command.
    if (!targetPtyId) {
      return null
    }
    const scopeKey = targetPtyId ?? terminalTabId
    let held: NativeChatTurnHeldOptionSurface | null = null
    const discoveredModels =
      modelListKey === null ? null : readNativeChatEnrichedModels(agent, modelListKey)
    const surface = createNativeChatPtySessionOptions({
      agent,
      scopeKey,
      ...(targetPtyId ? { fallbackScopeKey: terminalTabId } : {}),
      // Version-neutral family seeds keep the picker available while host discovery runs or fails.
      ...(discoveryContext ? { initialModels: discoveredModels ?? undefined } : {}),
      mode: targetPtyId ? 'live' : 'draft',
      modelLabel: sayNativeChatSessionOptionTranslated('model'),
      // A pick replayed at turn end waits for messages queued during the turn rather than cancelling them.
      dispatchCommand: (command, options) =>
        dispatchCommand(command, { ...options, afterQueuedSends: held?.sendingHeldPick() != null }),
      canSwitchOmpModel,
      onAgentPicker,
      demandModelCatalog: () => requestEnrichment(true)
    })
    held = surface
      ? holdNativeChatOptionPicksDuringTurns({
          surface,
          scopeKey: heldPickScope(agent, scopeKey),
          onHeldPickFailed: toastSessionOptionUpdateFailure
        })
      : null
    return held
  }, [
    agent,
    canSwitchOmpModel,
    dispatchCommand,
    discoveryContext,
    modelListKey,
    onAgentPicker,
    requestEnrichment,
    targetPtyId,
    terminalTabId
  ])

  useEffect(() => {
    surface?.setWorking(isWorking)
  }, [isWorking, surface])
  const heldScope = targetPtyId ? heldPickScope(agent, targetPtyId) : null
  useEffect(
    () => () => {
      if (heldScope) {
        dropNativeChatTurnHeldOptionPicks(heldScope)
      }
    },
    [heldScope]
  )

  useEffect(() => {
    if (!surface || (!reportedModel && !reportedEffort) || !targetPtyId) {
      return
    }
    const catalog = getAgentSessionOptionCatalog(agent)
    if (!catalog) {
      return
    }
    const models =
      (modelListKey === null ? null : readNativeChatEnrichedModels(agent, modelListKey)) ??
      catalog.models
    const currentModelDescriptor = surface.getSnapshot().find((row) => row.id === 'model')
    const selectedModelId =
      currentModelDescriptor?.kind.type === 'select'
        ? (currentModelDescriptor.kind.currentValue ?? null)
        : null
    // A new agent or session in the same terminal reports afresh, even the same model.
    const report = takeNativeChatStatusReport(
      appliedReportByPty,
      targetPtyId,
      agent,
      catalog,
      models,
      {
        model: reportedModel,
        providerSession: { id: reportingSessionId, effort: reportedEffort }
      },
      selectedModelId
    )
    if (report) {
      surface.reportSessionOptions(report.values, report.forNewModel)
    }
  }, [
    agent,
    discoveredModelsRevision,
    modelListKey,
    reportedEffort,
    reportedModel,
    reportingSessionId,
    surface,
    targetPtyId
  ])

  const applyDiscoveredModels = useEffectEvent(
    (models: Parameters<NativeChatPtySessionOptionsSurface['replaceModels']>[0]) => {
      surface?.replaceModels(models)
      setDiscoveredModelsRevision((revision) => revision + 1)
    }
  )
  const hasSurface = surface !== null
  // Not keyed on the surface: a rebuild is not a mount, so it must not re-probe a stale listing.
  useEffect(() => {
    if (!hasSurface || modelListKey === null) {
      return
    }
    const unsubscribe = subscribeNativeChatEnrichedModels(agent, modelListKey, (models) =>
      applyDiscoveredModels(models)
    )
    requestEnrichment(false)
    return unsubscribe
  }, [agent, hasSurface, modelListKey, requestEnrichment])

  const snapshot = useSyncExternalStore(
    surface?.subscribe ?? subscribeToNothing,
    surface?.getSnapshot ?? getEmptySnapshot,
    surface?.getSnapshot ?? getEmptySnapshot
  )
  return { surface, snapshot }
}
