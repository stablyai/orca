import type { AgentSessionConversationCommand } from '../../../../../../src/shared/agent-session/conversation-context/agent-session-conversation-command'
import type { StructuredAgentSessionComposerOptions } from '../../../../../../src/shared/agent-session/view/structured-agent-session-composer'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { getAgentSessionOptionCatalog } from '../../../../../../src/shared/agent-session/options/agent-session-option-catalog'
import type {
  NativeChatSessionOptionSettingsMutation,
  SessionOptionsSurface,
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import type { CatalogModel } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { MobileNativeChatSendOutcome } from '../../composer/delivery/mobile-native-chat-send'
import type { MobileNativeChatCommandOptions } from '../../composer/delivery/mobile-native-chat-command-write'
import type { NativeChatTurnHeldOptionSurface } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-turn-held-option-surface'
import { useMobileTurnHeldOptionPicks } from './use-mobile-turn-held-option-picks'
import {
  createMobileSurfaceEntry,
  type SurfaceEntry
} from './mobile-native-chat-session-option-surface-entry'
import {
  readNativeChatSessionOptionCache,
  writeNativeChatSessionOptionCache
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-cache'
import { createNativeChatSessionOptionRecord } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-state'
import {
  takeNativeChatStatusReport,
  type NativeChatStatusReportMemory
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-status-session-options'
import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import { nativeChatCommandOpensTerminal } from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  forgetMobileNativeChatAppliedSessionOptionFill,
  useMobileNativeChatAppliedSessionOptionSeed
} from './use-mobile-native-chat-applied-session-option-seed'
import { subscribeToNothing } from '../../../../../../src/shared/collections/subscribe-to-nothing'

export type MobileNativeChatSessionOptionsController = {
  optionSurface?: SessionOptionsSurface
  conversationCommands?: readonly AgentSessionConversationCommand[]
  compactInstructions?: boolean
  optionPickerRequest?: { id: string; sequence: number } | null
  snapshot: SessionOptionDescriptor[]
  pendingId: string | null
  /** Structured picks are taken before the chat attaches and applied when it does. */
  appliesOnAttach?: boolean
  /** A pick waits for the chat to attach. */
  heldPick?: boolean
  setOption: StructuredAgentSessionComposerOptions['setOption']
  invokeAction: (id: string) => Promise<boolean>
  recordCommand: (command: string) => void
}

type PendingOperation = { identity: string; id: string }
export type MobileNativeChatSessionOptionsHookArgs = {
  agent: string | null
  scopeKey: string | null
  appliedSessionOptions?: Record<string, SessionOptionValue>
  reportedModel: string | null
  reportedEffort?: string
  reportingSessionId?: string
  /** Picks made while the agent works are held and typed when the turn ends. */
  isWorking?: boolean
  discoveredModels?: CatalogModel[] | null
  modelSwitchCommand?: string
  dispatchCommand: (
    command: string,
    options?: MobileNativeChatCommandOptions
  ) => Promise<MobileNativeChatSendOutcome>
  onAgentPicker?: () => void
  /** Saves picks as the host's launch defaults, as desktop does. */
  writeSettings?: (mutation: NativeChatSessionOptionSettingsMutation) => void
  onOptionError?: (message: string) => void
}

const EMPTY_SNAPSHOT: SessionOptionDescriptor[] = []
const getEmptySnapshot = (): SessionOptionDescriptor[] => EMPTY_SNAPSHOT

// Kept across remounts: the same session repeating its model and effort is not fresh evidence, and reapplying it would revert a newer pick.
const appliedReportByScope: NativeChatStatusReportMemory = new Map()

/** A tab that runs another agent starts over: a new session there carries none of the old one's picks. */
function startScopeOverForAgent(scopeKey: string, agent: string): void {
  const cachedAgent = readNativeChatSessionOptionCache(scopeKey)?.agent
  if (cachedAgent !== undefined && cachedAgent !== agent) {
    writeNativeChatSessionOptionCache(scopeKey, createNativeChatSessionOptionRecord(agent))
    appliedReportByScope.delete(scopeKey)
    forgetMobileNativeChatAppliedSessionOptionFill(`${scopeKey}\0${agent}`)
  }
}

export function useMobileNativeChatSessionOptions(
  args: MobileNativeChatSessionOptionsHookArgs
): MobileNativeChatSessionOptionsController {
  const { agent, scopeKey, reportedModel, reportedEffort, reportingSessionId, discoveredModels } =
    args
  const catalog = agent ? getAgentSessionOptionCatalog(agent) : null
  const identity = agent && scopeKey && catalog ? `${scopeKey}\0${agent}` : null
  const canSwitchOmpModel = args.modelSwitchCommand === 'orca-model'
  const t = useMobileTranslation()
  const latest = useRef(args)
  const activeIdentityRef = useRef(identity)
  const [pending, setPending] = useState<PendingOperation | null>(null)
  // One surface per tab for this controller's life: a pick still on its way lands where the chat shows it on return.
  const [surfaces] = useState(() => new Map<string, SurfaceEntry>())

  useLayoutEffect(() => {
    latest.current = args
  })
  useLayoutEffect(() => {
    activeIdentityRef.current = identity
    return () => {
      activeIdentityRef.current = null
    }
  }, [identity])

  const entry = useMemo(() => {
    if (!identity || !agent || !scopeKey) {
      return null
    }
    const kept = surfaces.get(scopeKey)
    // A changed OMP switch capability rebuilds from the cache, which holds the latest selection.
    if (kept && kept.agent === agent && kept.canSwitchOmpModel === canSwitchOmpModel) {
      setBoundedScopeCacheEntry(surfaces, scopeKey, kept)
      return kept
    }
    if (kept && kept.agent !== agent) {
      kept.retired = true
    }
    startScopeOverForAgent(scopeKey, agent)
    const created = createMobileSurfaceEntry({
      agent,
      scopeKey,
      identity,
      canSwitchOmpModel,
      latest,
      activeIdentity: activeIdentityRef,
      t
    })
    if (created) {
      setBoundedScopeCacheEntry(surfaces, scopeKey, created)
    }
    return created
  }, [agent, canSwitchOmpModel, identity, scopeKey, surfaces, t])
  const surface = entry?.surface ?? null
  useMobileTurnHeldOptionPicks(surface, identity, args.isWorking === true)
  useMobileNativeChatAppliedSessionOptionSeed(surface, identity, args.appliedSessionOptions)

  useLayoutEffect(() => {
    if (entry && discoveredModels && entry.models !== discoveredModels) {
      entry.models = discoveredModels
      entry.surface.replaceModels(discoveredModels)
    }
  }, [discoveredModels, entry])

  useEffect(() => {
    if (!surface || !scopeKey || !agent || !catalog || (!reportedModel && !reportedEffort)) {
      return
    }
    const currentModelDescriptor = surface.getSnapshot().find((row) => row.id === 'model')
    const selectedModelId =
      currentModelDescriptor?.kind.type === 'select'
        ? (currentModelDescriptor.kind.currentValue ?? null)
        : null
    // Keep the surface's last discovered list while a reconnect refreshes discovery, avoiding a seed fallback.
    const report = takeNativeChatStatusReport(
      appliedReportByScope,
      scopeKey,
      agent,
      catalog,
      discoveredModels ?? entry?.models ?? catalog.models,
      { model: reportedModel, providerSession: { id: reportingSessionId, effort: reportedEffort } },
      selectedModelId
    )
    if (report) {
      surface.reportSessionOptions(report.values, report.forNewModel)
    }
  }, [
    agent,
    catalog,
    discoveredModels,
    entry,
    reportedEffort,
    reportedModel,
    reportingSessionId,
    scopeKey,
    surface
  ])

  const snapshot = useSyncExternalStore(
    surface?.subscribe ?? subscribeToNothing,
    surface?.getSnapshot ?? getEmptySnapshot,
    surface?.getSnapshot ?? getEmptySnapshot
  )

  const track = useCallback(
    (id: string, run: (target: NativeChatTurnHeldOptionSurface) => Promise<unknown>) => {
      if (!surface || !identity) {
        return Promise.resolve(false)
      }
      const operation = { identity, id }
      setPending(operation)
      return run(surface)
        .then(
          () => true,
          () => false
        )
        .finally(() => {
          setPending((current) => (current === operation ? null : current))
        })
    },
    [identity, surface]
  )
  const setOption = useCallback(
    (id: string, value: SessionOptionValue) => track(id, (target) => target.setOption(id, value)),
    [track]
  )
  const invokeAction = useCallback(
    (id: string) => track(id, (target) => target.invokeAction(id)),
    [track]
  )
  const recordCommand = useCallback(
    (command: string) => {
      surface?.recordOutgoingCommand(command)
      // Why: later chat sends would be typed into the TUI screen this command opened; a send that lands after the phone moved to another chat or agent must not switch that one.
      if (
        agent &&
        latest.current.scopeKey === scopeKey &&
        latest.current.agent === agent &&
        nativeChatCommandOpensTerminal(agent, command)
      ) {
        latest.current.onAgentPicker?.()
      }
    },
    [agent, scopeKey, surface]
  )
  const pendingId =
    pending && pending.identity === identity ? pending.id : (surface?.sendingHeldPick() ?? null)
  const optionSurface: SessionOptionsSurface | undefined = surface ?? undefined

  return useMemo(
    () => ({ optionSurface, snapshot, pendingId, setOption, invokeAction, recordCommand }),
    [optionSurface, snapshot, pendingId, setOption, invokeAction, recordCommand]
  )
}
