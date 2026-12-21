import { onAgentsRefreshedOnHost } from '../../preflight/agents-refreshed-on-host'
import { onManagedRuntimeReleasesChanged } from '../../node-runtime/managed-runtime-installation'
import { onLiveAccount } from './agent-model-catalog-running-account'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { readAccountList } from './agent-model-catalog-account-list'
import { captureAgentModelCatalogRead } from './agent-model-catalog-operation'
import { createAgentModelCatalogLookup } from './agent-model-catalog-lookup'
import { createAgentModelCatalogRefreshes } from './agent-model-catalog-refresh'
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

type CatalogProof = { scope: string; observationSeq: number; confirmedAt: number }
type RefreshStart = { issued: number | undefined; scope: string | undefined }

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

  const captureRead = (params: AgentModelCatalogReadParams) =>
    captureAgentModelCatalogRead(deps, lifetime.signal, params)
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
  // The scope's confirmed observation, or none for a scope with no bound listing or a retired one.
  const observedScope = (binding: AgentModelCatalogBinding | undefined) =>
    binding ? deps.store.observation(binding.fingerprint) : null
  // A refresh proves itself only with an observation issued after this request started.
  const refreshStart = (params: AgentModelCatalogReadParams): RefreshStart | undefined =>
    params.relist
      ? { issued: deps.store.issuedObservationSeq(), scope: memoryBinding(params)?.fingerprint }
      : undefined
  // The proof of the exact entry the rows came from, read in the same synchronous turn as the rows so
  // no probe can publish in between. Rows borrowed from another scope (the account list) carry none.
  const proofFor = (
    answer: AgentSessionModelCatalogResult,
    result: AgentSessionModelCatalogResult,
    params: AgentModelCatalogReadParams
  ): CatalogProof | undefined => {
    const binding = memoryBinding(params)
    const entry = observedScope(binding)
    if (
      answer !== result ||
      answer.origin === 'unknown' ||
      !binding ||
      !entry ||
      entry.fetchedAt !== answer.fetchedAt ||
      entry.observationSeq === undefined ||
      entry.confirmedAt === undefined
    ) {
      return undefined
    }
    const { observationSeq, confirmedAt } = entry
    return { scope: binding.fingerprint, observationSeq, confirmedAt }
  }
  const withObservation = (
    answer: AgentSessionModelCatalogResult,
    params: AgentModelCatalogReadParams,
    started: RefreshStart | undefined,
    proof: CatalogProof | undefined
  ): AgentSessionModelCatalogResult => {
    if (!proof || answer.origin === 'unknown') {
      return answer
    }
    // Issued after this request began: every sequence is unique across scopes and runs, so neither
    // a restored observation nor one confirmed in the same millisecond can pass for a new one.
    const refreshed =
      started?.issued !== undefined &&
      started.issued < proof.observationSeq &&
      // A scope that changed during the request was not the one asked about; that refresh is unproven.
      (started.scope === undefined || started.scope === proof.scope)
    return {
      ...answer,
      observation: {
        scope: proof.scope,
        observationSeq: proof.observationSeq,
        confirmedAt: proof.confirmedAt,
        ...(params.requestId !== undefined ? { requestId: params.requestId } : {}),
        ...(refreshed ? { refreshed: true as const } : {})
      }
    }
  }
  const readCatalogAnswer = async (
    params: AgentModelCatalogReadParams
  ): Promise<{ answer: AgentSessionModelCatalogResult; proof: CatalogProof | undefined }> => {
    const waits = !params.savedOnly && params.waitForListing
    const deadline = params.deadline ?? Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS
    if (waits) {
      const operation = params.operation ?? captureRead({ ...params, deadline })
      await waitForAgentModelCatalogRead({
        params,
        reader: { deadline, signal: operation.signal },
        store: deps.store,
        refresh: () => lookup.request(params, operation),
        binding: () => bindings.get(requestKey(params))
      })
    }
    const expired = waits && Date.now() >= deadline
    // Expiry ends the wait, but a still-current scope can describe the listing left behind.
    const answerParams =
      expired && params.operation?.current({ ignoreDeadline: true })
        ? { ...params, operation: undefined }
        : params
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
    const proof = proofFor(answer, result, answerParams)
    if (!expired || !answer.listingInProgress) {
      return { answer, proof }
    }
    // Expiring a reader cannot settle the listing, including for clients predating waitExpired.
    return { answer: { ...answer, waitExpired: true }, proof }
  }
  const answerFrom = async (
    params: AgentModelCatalogReadParams,
    started: RefreshStart | undefined
  ): Promise<AgentSessionModelCatalogResult> => {
    const { answer, proof } = await readCatalogAnswer(params)
    return withObservation(answer, params, started, proof)
  }
  return {
    captureRead,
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
      return answerFrom(params, refreshStart(params))
    },
    async demandAndRead(params) {
      // The baseline precedes the discovery this call starts, or that discovery could not prove itself.
      const started = refreshStart(params)
      const operation = params.operation ?? captureRead(params)
      const refresh = lookup.request(params, operation)
      let inputsChecked = !refresh
      void refresh?.inputsChecked.then(() => {
        inputsChecked = true
      })
      // Inputs this refresh finds changed already report their listing; the listing is never waited on.
      const inputCheckDeadline = Date.now() + AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS
      await waitWithinAgentModelCatalogRead(
        {
          deadline: Math.min(operation.deadline ?? Infinity, inputCheckDeadline),
          signal: operation.signal
        },
        refresh?.inputsChecked
      )
      const settled = inputsChecked || !operation.current()
      const answer = await answerFrom(params, started)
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
