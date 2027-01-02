import { onAgentsRefreshedOnHost } from '../../preflight/agents-refreshed-on-host'
import { onManagedRuntimeReleasesChanged } from '../../node-runtime/managed-runtime-installation'
import { onLiveAccount } from './agent-model-catalog-running-account'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import { track } from '../../telemetry/client'
import { readAccountList } from './agent-model-catalog-account-list'
import {
  captureAgentModelCatalogRead,
  interruptedAgentModelCatalogRead
} from './agent-model-catalog-operation'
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
  openCodeSiblingListing,
  openCodeWorktreePreview,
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
      const waits = !params.savedOnly && params.waitForListing
      const preview = params.agent === 'opencode2' && params.workspaceId && params.progress
      const deadline =
        params.deadline ??
        params.operation?.deadline ??
        Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS
      const initialFp = waits && params.relist ? memoryBinding(params)?.fingerprint : undefined
      const heldFailure =
        initialFp && deps.store.hasActiveFailure(initialFp) ? deps.store.failure(initialFp) : null
      const prior =
        initialFp && heldFailure ? deps.store.observation(initialFp)?.discovered : undefined
      const startedAt = Date.now()
      let interrupted: ReturnType<typeof interruptedAgentModelCatalogRead>
      let aborted = false
      const done = (answer: AgentSessionModelCatalogResult) => {
        if (heldFailure) {
          const fp = memoryBinding(params)?.fingerprint
          const entry = fp ? deps.store.observation(fp) : null
          const failed = !!fp && deps.store.hasActiveFailure(fp)
          const outcome =
            answer.origin !== 'unknown' &&
            !failed &&
            !!entry?.discovered &&
            entry.discovered !== prior &&
            entry.discovered.at >= startedAt &&
            !entry.startupFallback
              ? 'succeeded'
              : answer.waitExpired
                ? 'wait_expired'
                : interrupted || aborted || !failed
                  ? 'unfinished'
                  : answer.unavailable
                    ? UNAVAILABLE_OUTCOME[answer.unavailable.reason]
                    : 'failed'
          track('model_catalog_relist', {
            agent_kind: tuiAgentToAgentKind(params.agent),
            outcome,
            after_timeout: Boolean(heldFailure.timedOut)
          })
        }
        return answer
      }
      if (waits) {
        const operation = params.operation ?? captureRead({ ...params, deadline })
        const refresh = await waitForAgentModelCatalogRead({
          params,
          reader: { deadline, signal: operation.signal },
          store: deps.store,
          refresh: () => lookup.request(params, operation),
          binding: () => bindings.get(requestKey(params)),
          hasPreview: preview
            ? (bound) => !!openCodeSiblingListing(deps.store, bindings, params, bound)
            : undefined
        })
        aborted = operation.signal.aborted
        interrupted = interruptedAgentModelCatalogRead(operation, refresh?.invalidated, deadline)
        if (interrupted && !operation.current({ ignoreDeadline: true })) {
          return done(interrupted)
        }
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
      // A saved list still answers an interrupted read; only an empty answer must be asked again.
      if (interrupted && answer.origin === 'unknown') {
        return done({ ...answer, ...interrupted })
      }
      if (preview && !expired && answer.origin === 'unknown' && answer.listingInProgress) {
        const sibling = openCodeSiblingListing(deps.store, bindings, params, memoryBinding(params))
        if (sibling) {
          return done(openCodeWorktreePreview(sibling) ?? answer)
        }
      }
      if (!expired || !answer.listingInProgress) {
        return done(answer)
      }
      // Expiring a reader cannot settle the listing, including for clients predating waitExpired.
      return done({ ...answer, waitExpired: true })
    },
    async demandAndRead(params) {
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
      const answer = await this.read(params)
      const interrupted =
        !params.savedOnly && interruptedAgentModelCatalogRead(operation, refresh?.invalidated)
      if (interrupted) {
        return operation.current({ ignoreDeadline: true })
          ? { ...answer, listingInProgress: true }
          : interrupted
      }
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

const UNAVAILABLE_OUTCOME = {
  notSignedIn: 'not_signed_in',
  cliMissing: 'cli_missing',
  agentCommandNotRunnable: 'command_not_runnable'
} as const
