import type { AcpListingSession, AcpSessionModelDiscovery } from './acp-model-discovery-policy'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import { waitForProviderExitBeforeDeadline } from '../../provider-process/provider-process-exit-deadline'
import {
  runAgentModelCatalogListing,
  type AgentModelCatalogListingLaunch
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const LISTING_EXIT_WAIT_MS = 5_000

/** Runs after the listing process exits (waiting at most `exitWaitMs`), so the agent no longer
 *  writes the sessions it removes. Returns `true` when discard finished inline, or `false` when
 *  deferred to `listingProcess.onExit` (in which case `onDeferredComplete` runs after discard). */
export async function discardAcpListingSessions(
  agent: string,
  listing: AcpSessionModelDiscovery,
  sessionIds: readonly string[],
  listingProcess: Pick<ProviderAcquisitionConnection, 'onExit'> | undefined,
  session: Omit<AcpListingSession, 'sessionId'>,
  options?: {
    exitWaitMs?: number
    shouldRunDeferred?: () => boolean
    onDeferredComplete?: () => Promise<void> | void
  }
): Promise<boolean> {
  if (!listing.discardSession || sessionIds.length === 0) {
    return true
  }
  const discardSession = listing.discardSession
  const runDiscard = async (): Promise<void> => {
    for (const sessionId of sessionIds) {
      await discardSession({ ...session, sessionId }).catch((error: unknown) => {
        console.warn(`[acp-model-catalog] ${agent} kept a listing session:`, error)
      })
    }
  }
  if (listingProcess) {
    const exited = await waitForProviderExitBeforeDeadline(
      listingProcess,
      options?.exitWaitMs ?? LISTING_EXIT_WAIT_MS
    )
    if (!exited) {
      // Do not remove session files/locks while the listing process is still alive; wait for exit.
      let deferredStarted = false
      listingProcess.onExit(() => {
        if (deferredStarted) {
          return
        }
        deferredStarted = true
        const discardPromise =
          options?.shouldRunDeferred?.() === false ? Promise.resolve() : runDiscard()
        void discardPromise
          .finally(() => Promise.resolve(options?.onDeferredComplete?.()).catch(() => {}))
          .catch(() => {})
      })
      return false
    }
  }
  await runDiscard()
  return true
}

/** The listing's discard, run with its own binary, account and environment; null when the agent
 *  keeps no session to remove or the account has no home folder. */
export function acpListingSessionDiscard(
  agent: string,
  listing: AcpSessionModelDiscovery,
  accountHome: AgentSessionAccountHome,
  /** Where the listing's session ran. */
  cwd: string,
  launch: Omit<AgentModelCatalogListingLaunch, 'args'> & { prefixArgs: readonly string[] },
  runListing: typeof runAgentModelCatalogListing = runAgentModelCatalogListing,
  options?: { exitWaitMs?: number; shouldRunDeferred?: () => boolean }
):
  | ((
      sessionIds: readonly string[],
      listingProcess?: Pick<ProviderAcquisitionConnection, 'onExit'>,
      onDeferredComplete?: () => Promise<void> | void
    ) => Promise<boolean>)
  | null {
  const accountHomePath = listing.discardSession ? agentSessionAccountHomePath(accountHome) : null
  if (!accountHomePath) {
    return null
  }
  const { prefixArgs, ...base } = launch
  return (sessionIds, listingProcess, onDeferredComplete) =>
    discardAcpListingSessions(
      agent,
      listing,
      sessionIds,
      listingProcess,
      {
        cwd,
        accountHomePath,
        // Inline discards run even after cancellation; deferred post-timeout discards skip when the
        // listing gate aborted so they never mutate an account home during sign-in or runtime removal.
        runAgent: (agentArgs) =>
          runListing(
            { ...base, args: [...prefixArgs, ...agentArgs] },
            { site: `${agent}-listing-discard` }
          )
      },
      { ...options, onDeferredComplete }
    )
}

/** Coordinates session discard and private folder removal so folder deletion never races a live process or deferred discard. */
export async function cleanupAcpListingSession(input: {
  agent: string
  listing: AcpSessionModelDiscovery
  accountHome: AgentSessionAccountHome
  sessionCwd: string
  launch: Omit<AgentModelCatalogListingLaunch, 'args'> & { prefixArgs: readonly string[] }
  runListing?: typeof runAgentModelCatalogListing
  sessionIds: readonly string[]
  listingProcess: ProviderAcquisitionConnection | undefined
  folder: { remove(): Promise<void> } | null
  hasExited: (connection: ProviderAcquisitionConnection) => boolean
  exitWaitMs?: number
  shouldRunDeferred?: () => boolean
}): Promise<void> {
  const removeFolder = () => input.folder?.remove().catch(() => {})
  const discard = acpListingSessionDiscard(
    input.agent,
    input.listing,
    input.accountHome,
    input.sessionCwd,
    input.launch,
    input.runListing,
    { exitWaitMs: input.exitWaitMs, shouldRunDeferred: input.shouldRunDeferred }
  )
  const discardedNow = discard
    ? await discard(input.sessionIds, input.listingProcess, removeFolder)
    : true
  if (!discardedNow) {
    return
  }
  if (input.folder && input.listingProcess && !input.hasExited(input.listingProcess)) {
    input.listingProcess.onExit(() => void removeFolder())
  } else {
    await input.folder?.remove()
  }
}
