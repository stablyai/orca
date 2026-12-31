import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'

export type SessionTabsApplyOutcome<Tab> =
  | { accepted: false }
  | { accepted: true; effectiveTabs: readonly Tab[]; applicationRevision?: number }

export type SessionTabsStreamSource = 'list' | 'stream'

export type StreamHealth = 'probing' | 'live' | 'degraded'

export type RequestOwner = {
  generation: number
  barrier: number
  requirement: number
  applicationRevision: number
  listFence?: number
}

export type RequestCohort = {
  promise: Promise<void>
  resolve: () => void
  retry: boolean
}

export type MobileSessionTabsStreamHealthOptions<Result, Tab> = {
  client: RpcClient
  scope: string
  apply: (
    result: Result,
    source?: SessionTabsStreamSource,
    listFence?: number,
    /** Applies a result that had to wait, with all that follows one applied at once. */
    replay?: (streamed: boolean) => void
  ) => SessionTabsApplyOutcome<Tab>
  consumeAccepted: (
    result: Result,
    effectiveTabs: readonly Tab[],
    source: SessionTabsStreamSource
  ) => void
  observeListResult?: (result: Result, listFence?: number) => void
  canApplyConcurrentList?: (result: Result) => boolean
  captureListFence?: () => number
  hasRecoveryNeed: () => boolean
  allowRecoveryPoll?: () => boolean
  getApplicationRevision?: () => number
  onFetchStarted?: () => void
  onFetchSucceeded?: (result: Result) => void
  onFetchFailed?: (failure: RpcFailure) => void
  onFetchErrored?: (error: unknown) => void
}

export type StreamSubscription = {
  listener: (payload: unknown) => void
  cancel: () => void
}
