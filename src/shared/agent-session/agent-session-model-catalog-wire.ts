import type { AgentSessionUnavailable } from './failures/agent-session-availability'
import type { AgentSessionModelOption } from './options/model-catalog/agent-session-model-option'

export type AgentSessionFastModeState = 'off' | 'cooldown' | 'on'

export type AgentSessionFastModeSupport = {
  supported: boolean
  /** Provider-authored or host-normalized reason code; presentation may ignore unknown values. */
  reason?: string
}

/** Read the host catalog store outside session queues. unknown keeps the static seed; older hosts lack this additive read method. */
/** The scope's latest confirmed observation: a complete, settled, non-cached discovery probe. */
export type AgentSessionModelCatalogObservation = {
  /** Opaque identifier of the exact scope (account, config and CLI inputs) the listing describes. */
  scope: string
  /** Strictly increasing per scope; never moves backwards across restarts or concurrent probes. */
  observationSeq: number
  /** When that observation completed. Unlike fetchedAt, it moves on every confirmed probe. */
  confirmedAt: number
  /** Echo of the request's requestId, when the request carried one. */
  requestId?: string
  /** True only when an explicit refresh of this read completed with a new confirmed observation. */
  refreshed?: true
}

export type AgentSessionModelCatalogResult = {
  /** The host is running the listing this answer is waiting on (its first for the account, or
   *  the probe re-checking `unavailable`); a `waitForListing` read answers when it lands. Absent
   *  from a host that predates it; such a host sends it only with `unknown`. */
  listingInProgress?: true
  /** A `waitForListing` read ran out of budget while its listing still ran. The answer remains
   *  provisional with `listingInProgress`; a reader still showing the picker may wait again. */
  waitExpired?: true
  /** Why no chat can start under the account, as the host's probe last found it. Absent is
   *  unknown, which shows nothing; an older host never sends it. */
  unavailable?: AgentSessionUnavailable
} & (
  | { origin: 'unknown' }
  | {
      /** What produced the listing; any age is served, `fetchedAt` carries it. */
      origin: 'live-session' | 'probe'
      models: AgentSessionModelOption[]
      fastModeSupport?: AgentSessionFastModeSupport
      fetchedAt: number
      /** The listed default is the model a new chat here launches with: the agent's listing names
       *  its configured model and no workspace config can replace it. Absent from an older host. */
      listingNamesConfiguredModel?: boolean
      /** The named default holds in every workspace: the agent reads no project config for its
       *  model, so an answer naming no workspace serves any new chat. Absent from an older host. */
      defaultHoldsInEveryWorkspace?: true
      /** The models are this workspace's: its own config adds or removes some, so the answer serves
       *  no other workspace. Absent from an older host. */
      modelsDifferByWorkspace?: true
      /** The scope's latest confirmed observation. Absent from a host that predates it, and from a
       *  cached or unconfirmed listing. */
      observation?: AgentSessionModelCatalogObservation
    }
)
