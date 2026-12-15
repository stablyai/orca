import { onAgentsRefreshedOnHost } from '../../preflight/agents-refreshed-on-host'
import { onManagedRuntimeReleasesChanged } from '../../node-runtime/managed-runtime-installation'
import { onLiveAccount } from './agent-model-catalog-running-account'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { readAccountList } from './agent-model-catalog-account-list'
import { captureAgentModelCatalogRead } from './agent-model-catalog-operation'
import { createAgentModelCatalogLookup } from './agent-model-catalog-lookup'
import {
  createAgentModelCatalogRefreshes,
  type AgentModelCatalogRefresh
} from './agent-model-catalog-refresh'
import { createAgentModelCatalogLiveListings } from './agent-model-catalog-live-listings'
import { prewarmAgentModelCatalog } from './agent-model-catalog-prewarm'
import { agentModelCatalogSessionPeek } from './agent-model-catalog-session-peek'

import type {
  AgentModelCatalogServiceDeps,
  AgentModelCatalogService,
  AgentModelCatalogReadParams
} from './agent-model-catalog-service-contract'
export type { AgentModelCatalogServiceDeps, AgentModelCatalogService }
import { onAtRestCommandContextRetired } from '../agent-session-wire/options/at-rest-command-context'
import {
  createAgentModelCatalogSnapshot,
  agentModelCatalogRequestKey,
  agentModelCatalogScopeIdentity,
  retireAgentModelCatalogBindings,
  agentModelCatalogMemoryBinding,
  type AgentModelCatalogBinding
} from './agent-model-catalog-snapshot'
import { AgentModelCatalogAdmission } from './agent-model-catalog-admission'
import {
  AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS,
  AGENT_MODEL_CATALOG_PICKER_WAIT_MS,
  waitForAgentModelCatalogRead,
  waitWithinAgentModelCatalogRead
} from './agent-model-catalog-listing-waiters'

export function createAgentModelCatalogService(
  deps: AgentModelCatalogServiceDeps
): AgentModelCatalogService {
  const unbindRefresh = onAgentsRefreshedOnHost((userInitiated) =>
    deps.store.refreshInputs(userInitiated)
  )
  // Retire bound scopes when Orca's installed copy changes, and clear missing-CLI failures on any settle.
  const unbindReleases = onManagedRuntimeReleasesChanged((agent, releaseChanged) => {
    if (releaseChanged) {
      deps.store.expireLaunchScopes((catalogAgent) => catalogAgent === agent)
    }
    deps.store.refreshInputs(false)
  })
  const tasks = new Set<Promise<unknown>>()
  const lifetime = new AbortController()
  const admission = new AgentModelCatalogAdmission()

  const bindings = new Map<string, AgentModelCatalogBinding>()
  const requestKey = agentModelCatalogRequestKey.bind(null, deps)
  const capture = agentModelCatalogScopeIdentity.bind(null, deps)
  const refreshes = createAgentModelCatalogRefreshes({
    deps,
    lifetime: lifetime.signal,
    admission,
    bindings,
    requestKey,
    tasks
  })
  const lookup = createAgentModelCatalogLookup(deps, refreshes, requestKey, capture)
  const retireContext = (workspaceId?: string, sources = true): void => {
    if (sources) {
      live.retireContext(workspaceId)
    }
    retireAgentModelCatalogBindings(bindings, workspaceId)
    refreshes.retire(workspaceId)
  }
  const live = createAgentModelCatalogLiveListings(deps, lifetime.signal)
  const unbindRetirement = onAtRestCommandContextRetired((workspaceId) =>
    retireContext(workspaceId, workspaceId !== undefined)
  )
  const memoryBinding = (params: AgentModelCatalogReadParams) =>
    agentModelCatalogMemoryBinding(deps, params, bindings, capture)
  // In progress while a refresh this read would join still runs.
  const snapshot = createAgentModelCatalogSnapshot(
    deps,
    memoryBinding,
    (params) => lookup.pending(params),
    () => lifetime.signal.aborted
  )

  const captureRead = (params: AgentModelCatalogReadParams, parentSignal?: AbortSignal) =>
    captureAgentModelCatalogRead(deps, lifetime.signal, params, parentSignal)
  const canSupersede = (
    params: AgentModelCatalogReadParams,
    joined: AgentModelCatalogRefresh | undefined,
    attempt: number
  ): boolean => {
    if (lifetime.signal.aborted) {
      return false
    }
    if (joined?.superseded() === true) {
      return (
        params.operation === undefined ||
        params.operation.current({ ignoreDeadline: true, ignoreRetirement: true })
      )
    }
    return (
      !joined &&
      attempt === 0 &&
      params.operation !== undefined &&
      !params.operation.current() &&
      params.operation.current({ ignoreRetirement: true })
    )
  }
  // The read asks for the shared refresh and waits on it only within its own budget.
  const demand = async (params: AgentModelCatalogReadParams): Promise<void> => {
    const operation = params.operation ?? captureRead(params)
    await waitWithinAgentModelCatalogRead(operation, lookup.request(params, operation)?.done)
  }
  const flush = (params: AgentModelCatalogReadParams) => {
    const bound = memoryBinding(params)
    if (!params.savedOnly && bound?.current()) {
      deps.store.flushProgress(bound.fingerprint)
    }
  }
  return {
    captureRead: (params) => captureRead(params),
    snapshot: (params) => {
      flush(params)
      return snapshot(params)
    },
    demand: async (params) => {
      if (!params.savedOnly) {
        await demand(params)
      }
    },
    async prepareSaved(params) {
      if (!memoryBinding(params)) {
        await demand({ ...params, savedOnly: true })
      }
      return snapshot({ ...params, savedOnly: true })
    },
    captureSource: live.captureSource,
    retireContext,
    peek: agentModelCatalogSessionPeek(deps, memoryBinding),
    providerStarted(record, source) {
      expireAgentModelCatalogBoundFailure(deps, bindings, record, source)
      live.providerStarted(record, source)
    },
    async read(params) {
      const waits = !params.savedOnly && params.waitForListing
      const deadline = params.deadline ?? Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS
      let readParams = params
      if (waits) {
        const maxAttempts = 8
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const attemptParams =
            attempt === 0 ? params : { ...params, operation: undefined, relist: undefined }
          const operation =
            attemptParams.operation ??
            captureRead({ ...attemptParams, deadline }, params.operation?.signal)
          let joined: AgentModelCatalogRefresh | undefined
          await waitForAgentModelCatalogRead({
            params: attemptParams,
            reader: { deadline, signal: operation.signal },
            store: deps.store,
            refresh: () => {
              joined = lookup.request(attemptParams, operation)
              return joined
            },
            binding: () => bindings.get(requestKey(attemptParams))
          })
          readParams = attempt === 0 ? params : { ...attemptParams, operation }
          if (!canSupersede(params, joined, attempt)) {
            break
          }
          if (Date.now() >= deadline || attempt + 1 >= maxAttempts) {
            // Superseding at the deadline still leaves demand for the replacement scope.
            const replacementParams = { ...params, operation: undefined, relist: undefined }
            const replacementOp = captureRead(
              { ...replacementParams, deadline: undefined },
              params.operation?.signal
            )
            lookup.request(replacementParams, replacementOp)
            readParams = replacementParams
            break
          }
        }
      }
      const expired = waits && Date.now() >= deadline
      // Expiry ends the wait, but a still-current scope can describe the listing left behind.
      const answerParams =
        expired && readParams.operation?.current({ ignoreDeadline: true })
          ? { ...readParams, operation: undefined }
          : readParams
      flush(answerParams)
      const result = snapshot(answerParams)
      const answer = lifetime.signal.aborted
        ? result
        : readAccountList(
            deps,
            answerParams,
            result,
            () => memoryBinding({ agent: params.agent })?.base
          )
      if (!expired || !answer.listingInProgress) {
        return answer
      }
      // Expiring a reader cannot settle the listing, including for clients predating waitExpired.
      return { ...answer, waitExpired: true }
    },
    async demandAndRead(params) {
      const readDeadline = params.operation?.deadline ?? params.deadline
      const inputCheckDeadline = Math.min(
        readDeadline ?? Infinity,
        Date.now() + AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS
      )
      let readParams = params
      let settled = false
      const maxAttempts = 8
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const attemptParams =
          attempt === 0 ? params : { ...params, operation: undefined, relist: undefined }
        const operation =
          attemptParams.operation ??
          captureRead({ ...attemptParams, deadline: readDeadline }, params.operation?.signal)
        const refresh = lookup.request(attemptParams, operation)
        let inputsChecked = !refresh
        void refresh?.inputsChecked.then(() => {
          inputsChecked = true
        })
        // Inputs this refresh finds changed already report their listing; the listing is never waited on.
        await waitWithinAgentModelCatalogRead(
          {
            deadline: Math.min(operation.deadline ?? Infinity, inputCheckDeadline),
            signal: operation.signal
          },
          refresh?.inputsChecked
        )
        readParams = attempt === 0 ? params : { ...attemptParams, operation }
        if (canSupersede(params, refresh, attempt)) {
          if (Date.now() < inputCheckDeadline && attempt + 1 < maxAttempts) {
            continue
          }
          const replacementParams = { ...params, operation: undefined, relist: undefined }
          const replacementOp = captureRead(
            { ...replacementParams, deadline: readDeadline },
            params.operation?.signal
          )
          lookup.request(replacementParams, replacementOp)
          readParams = { ...replacementParams, operation: replacementOp }
          settled = false
          break
        }
        settled = inputsChecked || !operation.current()
        break
      }
      const answer = await this.read(readParams)
      // The refresh may still find its inputs changed, so the client follows with a waiting read.
      return settled ? answer : { ...answer, listingInProgress: true }
    },
    recordLiveListing: live.recordLiveListing,
    async prewarm() {
      await prewarmAgentModelCatalog(deps, lifetime.signal, (params) => this.read(params))
    },
    async stop() {
      lifetime.abort()
      unbindRetirement()
      unbindRefresh()
      unbindReleases()
      retireContext()
      deps.store.clearPartialAttempts()
      await Promise.allSettled(tasks)
    }
  }
}

/** The invocation-qualified binding may differ from a live listing's account key. */
function expireAgentModelCatalogBoundFailure(
  deps: AgentModelCatalogServiceDeps,
  bindings: ReadonlyMap<string, AgentModelCatalogBinding>,
  record: AgentSessionRecord,
  source?: () => boolean
): void {
  const view = agentSessionConversationView(record)
  const bound = bindings.get(
    agentModelCatalogRequestKey(deps, {
      agent: record.provider,
      sessionId: record.sessionId,
      inSessionWorkspace: true,
      records: {
        record: view,
        scoped: onLiveAccount(deps, view),
        savedOnly: false,
        live: !!deps.liveAccountHome?.(record.sessionId)
      }
    })
  )
  if (bound?.current() && source?.() !== false) {
    deps.store.expireFailure(bound.fingerprint)
  }
}
