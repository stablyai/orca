import {
  readCatalogHost,
  readCatalogRevision,
  useManagedCatalogBinding
} from './use-managed-catalog-binding'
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
import type { AgentSessionModelCatalogResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentSessionOptionCatalog } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  settleStructuredAgentSessionBuiltinCatalog,
  type StructuredAgentSessionOptionState
} from '../../../../../../../shared/agent-session/options/structured-agent-session-options'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { recordHostModelCatalogSnapshot } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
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
  joinHostModelListingWait,
  takeHostModelCatalogDemand
} from '../../../../../../../shared/agent-session/options/model-catalog/host-model-listing-waits'
import { usesModelSpecificAcpEfforts } from '../../../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'

const subscribeToNothing = (): (() => void) => () => {}

/** Warm visible chats from the host catalog and share one listing wait per chat. Recheck held unavailability on agent changes, focus and turn edges. */
export function useHostModelCatalogUpgrade(args: {
  demandOwner?: object
  agent: AgentType
  selectedModel?: string
  sessionId: string
  target: RuntimeClientTarget
  optionCatalog: AgentSessionOptionCatalog | null
  /** The pane is on screen: a read can start a listing process, so hidden restored tabs must not. */
  enabled: boolean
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
}): { unavailable: AgentSessionUnavailable | null; demandModelCatalog: () => void } {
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
  const waitKey = `${structuredAgentSessionHostKey(target)}\u0000${agent}\u0000${sessionId}`
  // Re-read Antigravity's catalog and drop stale signed-out verdicts on sign-in or auth changes across threads.
  const antigravityCatalogVersion = useSyncExternalStore(
    agent === 'antigravity' && enabled ? subscribeAntigravityChatSignIns : subscribeToNothing,
    () => (agent === 'antigravity' ? readAntigravityChatCatalogVersion(target) : 0),
    () => 0
  )
  const { provider, manual, host, bound, boundId, managedAccountKey } = useManagedCatalogBinding(
    agent,
    target.kind === 'local',
    waitKey,
    fence,
    args.providerRunning === true && (!newLaunch || args.hasTurn === true)
  )
  const catalogVersion = JSON.stringify([antigravityCatalogVersion, managedAccountKey, host])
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
  const [rereads, setRereads] = useState(0)
  const recheck = useCallback(() => setRereads((count) => count + 1), [])
  // Rechecking a refused Command spawns a login shell, so focus and turn edges leave it to picker opens.
  const said = unavailable !== null && unavailable.reason !== 'agentCommandNotRunnable'
  const demandOwner = args.demandOwner ?? activeOptionRecordRef
  const consumed = useRef(0)
  const reportedUnpickedModel = args.reportedUnpickedModel === true
  // Agent start/stop invalidates reasons derived from its previous run.
  const running = args.providerRunning === true
  const canDiscoverEfforts =
    useStructuredAgentSessionHostCapabilityState(
      usesModelSpecificAcpEfforts(agent) ? target : null,
      AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
    ) === 'supported'
  const selectedModel = canDiscoverEfforts ? args.selectedModel : undefined
  const scope = JSON.stringify([waitKey, host, running, bound, fence])
  const turn = args.turnId ?? null
  const held = useRef<{ scope: string; turn: string | null } | null>(null)
  useEffect(() => {
    const previous = held.current
    held.current = enabled && said ? { scope, turn } : null
    if (!enabled || !said) {
      return
    }
    if (previous?.scope === scope && previous.turn !== turn) {
      recheck()
    }
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [enabled, said, recheck, scope, turn])
  const hidden = useRef<{ key: string; revision: string } | null>(null)
  useEffect(() => {
    if (!enabled || !optionCatalog) {
      if (!enabled && hidden.current?.key !== waitKey) {
        hidden.current = { key: waitKey, revision: readCatalogRevision(provider) }
      }
      return
    }
    const restingActivation =
      !running &&
      !newLaunch &&
      hidden.current?.key === waitKey &&
      hidden.current.revision === readCatalogRevision(provider)
    hidden.current = null
    const managed = agent === 'claude' || agent === 'codex'
    const selection = { manual, auth: managedAccountKey, boundId }
    const passive =
      managed &&
      !takeHostModelCatalogDemand(demandOwner, waitKey, selection, restingActivation) &&
      consumed.current === rereads
    consumed.current = rereads
    let stale = false
    // A read sent before the chat's first turn or send answers for the account a new chat pins;
    // so does the listing such a read waits on, whichever later run picks that up. Each new read decides alone.
    const readRecords = recordsNewChat.current
    const currentHost = () => (provider ? readCatalogHost(provider) : undefined)
    const hostAtRead = host
    const listingKey = managed ? JSON.stringify([scope, catalogVersion]) : waitKey
    const expired = () => stale || hostAtRead !== currentHost()
    const waitRecords =
      readRecords ||
      (recordingWait.current === listingKey && isHostModelListingWaitInFlight(listingKey))
    const params = {
      agent,
      sessionId,
      ...(passive ? { savedOnly: true } : {}),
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
      if (expired()) {
        return
      }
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
      if (!passive && catalog && records) {
        recordHostModelCatalogSnapshot(target, agent, worktree ?? '', catalog)
      }
      receiver.current(catalog, settled ? 'settled' : event)
    }
    let leave: (() => void) | null = null
    const waitForListing = (): void => {
      recordingWait.current = waitRecords ? listingKey : null
      leave = joinHostModelListingWait(
        listingKey,
        () =>
          hostAtRead !== currentHost()
            ? Promise.reject(new Error('Host account changed'))
            : read(true),
        (catalog) => {
          apply(
            catalog,
            catalog !== null && !catalog.listingInProgress && catalog.origin !== 'unknown',
            'progress',
            waitRecords
          )
          if (!expired() && catalog && catalog.origin !== 'unknown' && !catalog.listingInProgress) {
            onListingLanded?.()
          }
        }
      )
    }
    if (!passive && isHostModelListingWaitInFlight(listingKey)) {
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
          if (expired()) {
            return
          }
          if (!passive || catalog.origin !== 'unknown' || catalog.unavailable) {
            apply(catalog)
          }
          // Only hosts reporting an active listing support the wait parameter.
          if (!passive && catalog.listingInProgress === true) {
            waitForListing()
          }
        })
        .catch(() => {
          if (!passive && !expired()) {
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
    boundId,
    demandOwner,
    host,
    manual,
    managedAccountKey,
    provider,
    enabled,
    newLaunch,
    onListingLanded,
    optionCatalog,
    reportedUnpickedModel,
    rereads,
    running,
    sessionId,
    selectedModel,
    scope,
    target,
    updateOptionState,
    waitKey,
    worktree
  ])
  return { unavailable, demandModelCatalog: recheck }
}
