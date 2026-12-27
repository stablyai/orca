import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject
} from 'react'
import {
  readAgentSessionUnavailable,
  type AgentSessionUnavailable
} from '../../../../../../../shared/agent-session/failures/agent-session-availability'
import type { AgentSessionModelVersionFloors } from '../../../../../../../shared/agent-session/agent-session-model-catalog-wire'
import type { AgentSessionModelCatalogResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentSessionOptionCatalog } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  settleStructuredAgentSessionBuiltinCatalog,
  type StructuredAgentSessionOptionState
} from '../../../../../../../shared/agent-session/options/structured-agent-session-options'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  hostModelCatalogRefreshGeneration,
  recordHostModelCatalogSnapshot,
  subscribeHostModelCatalogForgotten
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import {
  readAntigravityChatCatalogVersion,
  subscribeAntigravityChatSignIns
} from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { StructuredAgentSessionOptionRecord } from '../../../../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import {
  isHostModelListingWaitInFlight,
  joinHostModelListingWait
} from '../../../../../../../shared/agent-session/options/model-catalog/host-model-listing-waits'
import { usesModelSpecificAcpEfforts } from '../../../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** Warm visible chats from the host catalog and share one listing wait per chat. Recheck held unavailability on agent changes, focus and turn edges. */
export function useHostModelCatalogUpgrade(args: {
  agent: AgentType
  selectedModel?: string
  sessionId: string
  target: RuntimeClientTarget
  optionCatalog: AgentSessionOptionCatalog | null
  /** The pane is on screen: a read can start a listing process, so hidden restored tabs must not. */
  enabled: boolean
  transportEnabled: boolean
  /** A launch runs the CLI default when nothing is seeded; a reopened session may not. */
  newLaunch: boolean
  /** Where the launch runs: the host names no default its config could replace. */
  worktree?: string
  /** The chat has a turn or a send, so its answers are its own account's, which a new chat may no longer pin. */
  hasTurn?: boolean
  fence: number | null
  /** The chat's running turn: one running proves its start, which the host re-checks against. */
  turnId?: string | null
  /** A new chat’s unpicked reported model may establish the configured default; refresh the next chat’s first-frame cache. */
  reportedUnpickedModel?: boolean
  /** The host runs the chat's agent: a reason its start gave ends with it. */
  providerRunning?: boolean
  /** A listing landed after the chat's options were read, which answered without it. */
  onListingLanded?: () => void
  receiveCatalog: (
    catalog: AgentSessionModelCatalogResult | null,
    event: 'demand' | 'progress' | 'settled'
  ) => void
  activeOptionRecordRef: MutableRefObject<StructuredAgentSessionOptionRecord>
  updateOptionState: (
    update: (current: StructuredAgentSessionOptionState) => StructuredAgentSessionOptionState
  ) => void
}): {
  unavailable: AgentSessionUnavailable | null
  versionFloors: AgentSessionModelVersionFloors | undefined
  demandModelCatalog: () => void
} {
  const {
    activeOptionRecordRef,
    agent,
    enabled,
    fence,
    newLaunch,
    onListingLanded,
    optionCatalog,
    sessionId,
    target,
    updateOptionState,
    worktree
  } = args
  const receiver = useRef(args.receiveCatalog)
  const recordsNewChat = useRef(newLaunch && args.hasTurn !== true)
  const recordingWait = useRef<string | null>(null)
  useEffect(() => {
    receiver.current = args.receiveCatalog
    recordsNewChat.current = newLaunch && args.hasTurn !== true
  }, [args.receiveCatalog, newLaunch, args.hasTurn])
  // Publishing pins the chat’s account and invalidates any listing read begun before creation.
  const waitKey = `${structuredAgentSessionHostKey(target)}\u0000${agent}\u0000${sessionId}\u0000${args.transportEnabled}`
  // Re-read Antigravity's catalog and drop stale signed-out verdicts on sign-in or auth changes across threads.
  const antigravityCatalogVersion = useSyncExternalStore(
    agent === 'antigravity' && enabled ? subscribeAntigravityChatSignIns : subscribeToNothing,
    () => (agent === 'antigravity' ? readAntigravityChatCatalogVersion(target) : 0),
    () => 0
  )
  // Re-read visible chats when this host's catalog for `agent` is explicitly refreshed.
  const hostCatalogRefreshGeneration = useSyncExternalStore(
    enabled ? subscribeHostModelCatalogForgotten : subscribeToNothing,
    () => (enabled ? hostModelCatalogRefreshGeneration(target, agent) : 0),
    () => 0
  )
  // Re-read Claude/Codex catalogs on active account switch, removal, or re-sign-in so chats at rest clear immediately.
  const managedAccountKey = useAppStoreKey('settings', (fieldValue) => {
    const settings = enabled && target.kind === 'local' ? fieldValue : null
    if (!settings || (agent !== 'claude' && agent !== 'codex')) {
      return ''
    }
    const id =
      agent === 'claude'
        ? (settings.activeClaudeManagedAccountIdsByRuntime?.host ??
          settings.activeClaudeManagedAccountId ??
          null)
        : (settings.activeCodexManagedAccountIdsByRuntime?.host ??
          settings.activeCodexManagedAccountId ??
          null)
    const accounts =
      agent === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
    const active = id ? accounts?.find((entry) => entry.id === id) : undefined
    return `${id ?? ''}:${active?.lastAuthenticatedAt ?? ''}`
  })
  const catalogVersion = `${antigravityCatalogVersion}\u0000${managedAccountKey}`
  const [verdict, setVerdict] = useState<{
    key: string
    unavailable: AgentSessionUnavailable | null
    catalogVersion: string
  } | null>(null)
  const unavailable =
    verdict?.key === waitKey &&
    !(verdict.unavailable?.reason === 'notSignedIn' && verdict.catalogVersion !== catalogVersion)
      ? verdict.unavailable
      : null
  const floorsKey = `${waitKey}\u0000${catalogVersion}`
  const [floors, setFloors] = useState<{ key: string; is: AgentSessionModelVersionFloors }>()
  const [rereads, setRereads] = useState(0)
  const recheck = useCallback(() => setRereads((count) => count + 1), [])
  // Rechecking a refused Command spawns a login shell, so focus and turn edges leave it to picker opens.
  const said = unavailable !== null && unavailable.reason !== 'agentCommandNotRunnable'
  const turnWhileSaid = said ? (args.turnId ?? null) : null
  const reportedUnpickedModel = args.reportedUnpickedModel === true
  // Agent start/stop invalidates reasons derived from its previous run.
  const running = args.providerRunning === true
  const canDiscoverEfforts =
    useStructuredAgentSessionHostCapabilityState(
      usesModelSpecificAcpEfforts(agent) ? target : null,
      AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
    ) === 'supported'
  const selectedModel = canDiscoverEfforts ? args.selectedModel : undefined
  useEffect(() => {
    if (!said) {
      return
    }
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [said, recheck])
  useEffect(() => {
    if (!enabled || !optionCatalog) {
      return
    }
    let stale = false
    // A read sent before the chat's first turn or send answers for the account a new chat pins;
    // so does the listing such a read waits on, whichever later run picks that up. Each new read decides alone.
    const readRecords = recordsNewChat.current
    const waitRecords =
      readRecords || (recordingWait.current === waitKey && isHostModelListingWaitInFlight(waitKey))
    const params = {
      agent,
      sessionId,
      ...(selectedModel ? { selectedModel } : {}),
      ...(newLaunch && worktree ? { worktree } : {})
    }
    const read = (waitForListing: boolean): Promise<AgentSessionModelCatalogResult> =>
      callStructuredAgentSession<AgentSessionModelCatalogResult>(
        target,
        'agentSession.modelCatalog',
        waitForListing ? { ...params, waitForListing } : params
      )
    const apply = (
      catalog: AgentSessionModelCatalogResult | null,
      settled = false,
      event: 'demand' | 'progress' = 'demand',
      records = readRecords
    ): void => {
      if (stale) {
        return
      }
      const missing = catalog && catalog.origin !== 'unknown' ? catalog.versionFloors : undefined
      setFloors(missing && { key: floorsKey, is: missing })
      const next = readAgentSessionUnavailable(catalog?.unavailable)
      setVerdict((current) => {
        const shown =
          current?.key === waitKey &&
          !(
            current.unavailable?.reason === 'notSignedIn' &&
            current.catalogVersion !== catalogVersion
          )
            ? current.unavailable
            : null
        // Retain existing reasons during listing but never newly show stale ones; the shared wait’s reply decides.
        return (JSON.stringify(shown) === JSON.stringify(next) &&
          current?.catalogVersion === catalogVersion) ||
          (catalog?.listingInProgress === true && next !== null)
          ? current
          : { key: waitKey, unavailable: next, catalogVersion }
      })
      // A new chat's answer is the account's a new chat pins, so the next chat starts from it.
      if (catalog && records) {
        recordHostModelCatalogSnapshot(target, agent, worktree ?? '', catalog)
      }
      receiver.current(catalog, settled ? 'settled' : event)
    }
    let leave: (() => void) | null = null
    const waitForListing = (): void => {
      recordingWait.current = waitRecords ? waitKey : null
      leave = joinHostModelListingWait(
        waitKey,
        () => read(true),
        (catalog) => {
          apply(
            catalog,
            catalog !== null && !catalog.listingInProgress && catalog.origin !== 'unknown',
            'progress',
            waitRecords
          )
          if (catalog && catalog.origin !== 'unknown' && !catalog.listingInProgress) {
            onListingLanded?.()
          }
        }
      )
    }
    if (isHostModelListingWaitInFlight(waitKey)) {
      // Register a newly chosen target with the host's shared in-flight discovery.
      if (selectedModel) {
        void read(false)
          .then((catalog) => apply(catalog))
          .catch(() => {})
      }
      // A joined listing is still pending, so it cannot settle the seed as installed inventory.
      updateOptionState((current) =>
        current.record === activeOptionRecordRef.current
          ? settleStructuredAgentSessionBuiltinCatalog(current, true)
          : current
      )
      waitForListing()
    } else {
      void read(false)
        .then((catalog) => {
          if (stale) {
            return
          }
          apply(catalog)
          // Only hosts reporting an active listing support the wait parameter.
          if (catalog.listingInProgress === true) {
            waitForListing()
          }
        })
        .catch(() => {
          if (!stale) {
            apply(null)
          }
        })
    }
    return () => {
      stale = true
      leave?.()
    }
  }, [
    activeOptionRecordRef,
    agent,
    catalogVersion,
    enabled,
    fence,
    floorsKey,
    hostCatalogRefreshGeneration,
    newLaunch,
    onListingLanded,
    optionCatalog,
    reportedUnpickedModel,
    rereads,
    running,
    sessionId,
    selectedModel,
    turnWhileSaid,
    target,
    updateOptionState,
    waitKey,
    worktree
  ])
  const versionFloors = floors?.key === floorsKey ? floors.is : undefined
  return { unavailable, versionFloors, demandModelCatalog: recheck }
}
