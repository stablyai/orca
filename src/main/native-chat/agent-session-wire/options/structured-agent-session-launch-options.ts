// Apply bot-level launch options to existing structured sessions using native chat's option path.
import { isAgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  shallowOptionsEqual,
  buildAtRestLaunchPatch,
  buildLaunchOptionsPatch,
  changesCodexModelProvider,
  type AtRestAgentSessionOptionsReplacement,
  type LaunchPatchMeta,
  type LaunchOptionsStageTarget
} from '../../../runtime/agent-session/records/agent-session-record-options'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionChangeOrigin } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { structuredAgentSessionCatalogScopeOwned } from './structured-agent-session-catalog-reads'
import { resolveSwitchModelDisplayLabel } from '../operations/structured-agent-session-provider-handoff'
import * as stageOp from '../operations/structured-agent-session-target-selection'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { oldestQueuedSubmission } from '../startup/structured-agent-session-start-failure-row'
import { confirmIdleStructuredAgentSessionOption } from './structured-agent-session-idle-option'
import {
  computeNextLaunchOptions,
  type LaunchOptionsEdit
} from './structured-agent-session-next-launch-options'
import {
  beginChildResetUpdate,
  childResetKeys,
  pruneResolvedKeys,
  readPreClearMessageIds,
  recordPreClearMessageIds,
  sessionClearedOptions
} from './structured-agent-session-launch-reset'

const pendingSync = new Map<string, { syncId: number; input: LaunchOptionsInput }>()
let nextSyncId = 0
type LaunchOptionsContext = StructuredAgentSessionMutationContext & {
  publishRecordNotes: (sessionId: string) => void
}
type LaunchOptionsInput = LaunchOptionsEdit & {
  provider: string
  changedBy?: AgentSessionChangeOrigin
  isCurrent?: () => boolean
  onFailure?: () => void
  stageTargets?: readonly LaunchOptionsStageTarget[]
}

const defaults = ['antigravity', 'codex', 'dsh', 'grok', 'hermes', 'minimax-code', 'omp', 'pi']
const clearsToDefault = (agent: string, keys: string[]) =>
  keys.includes('model') && defaults.includes(agent)

async function applyLaunchDefault(
  { deps, sessions }: LaunchOptionsContext,
  { provider: agent, sessionId, options = {} }: AgentSessionRecord,
  change: NonNullable<ReturnType<typeof computeNextLaunchOptions>>,
  lookup = { timedOut: false }
) {
  const { nextOptions, clearedKeys } = change
  const read = async () => {
    const params = { agent, sessionId, savedOnly: true, inSessionWorkspace: true } as const
    const session = sessions.get(sessionId)
    const records = await structuredAgentSessionCatalogScopeOwned(deps, params, session)
    const deadline = Date.now() + 3_000
    const request = { ...params, records, deadline, verifiedOnly: 'launch' } as const
    try {
      return records?.scoped && (await deps.modelCatalog?.prepareSaved(request))
    } finally {
      lookup.timedOut = Date.now() >= deadline
    }
  }
  const result = !lookup.timedOut && deps.modelCatalog && (await read().catch(() => undefined))
  const models = result && result.origin !== 'unknown' && !result.unavailable ? result.models : []
  const row = models.find((m) => m.isDefault)
  if (row) {
    nextOptions.model = row.id
    if (row.declaredDefaultEffort) {
      nextOptions.effort ??= row.declaredDefaultEffort
    }
  } else if (agent === 'antigravity' || agent === 'codex') {
    nextOptions.model = options.model
    if (options.effort !== undefined) {
      nextOptions.effort = options.effort
    } else {
      delete nextOptions.effort
    }
  }
  change.clearedKeys = clearedKeys.filter((key) => nextOptions[key] === undefined)
  if (!row) {
    return
  }
  return (_: string, id?: string) =>
    resolveSwitchModelDisplayLabel(deps, agent, id, sessionId, null, models)
}

const warnSync = (
  ctx: LaunchOptionsContext,
  msg: string,
  sessionId: string,
  error: unknown,
  scope = 'bot-launch-sync'
) => ctx.deps.logger.warn(msg, { scope, sessionId, error })

const readEligibleRecord = (
  store: LaunchOptionsContext['deps']['store'],
  id: string,
  provider: string
) =>
  store.deletedChats.hasSession(id) || store.isSessionUnreadable(id)
    ? null
    : ((r) => (r?.provider === provider ? r : null))(store.getRecord(id))

const leaseMoved = (error: unknown) =>
  isAgentSessionRefusalError(error) && error.refusal.details?.reason === 'leaseMoved'

async function applySingleLaunchOptions(
  context: LaunchOptionsContext,
  sessionId: string,
  input: LaunchOptionsInput,
  syncId = (nextSyncId += 1),
  attempt = 0
): Promise<boolean> {
  if (attempt === 0) {
    // Carry a superseded sync's baseline so unpinned keys are not dropped.
    const older = pendingSync.get(sessionId)?.input
    if (older) {
      const { previousOptions: mine, ...rest } = input
      input =
        older.previousOptions && mine
          ? { ...rest, previousOptions: { ...older.previousOptions, ...mine } }
          : rest
      if (older.editedKeys && rest.editedKeys) {
        input = { ...input, editedKeys: [...older.editedKeys, ...rest.editedKeys] }
      }
    }
    pendingSync.set(sessionId, { syncId, input })
  }
  let deferred = false
  try {
    return await context.serialize(sessionId, async () => {
      if (pendingSync.get(sessionId)?.syncId !== syncId || input.isCurrent?.() === false) {
        return false
      }
      const flight = context.startFlights.get(sessionId)
      const defer = () => {
        // The save returns before the retry, so this chat is not yet in sync.
        input.onFailure?.()
        if (attempt < 3) {
          deferred = true
          // Never hold bots.update on a slow/hung start; re-apply once the flight settles.
          const retry = (flight?.outcome ?? Promise.resolve())
            .catch(() => {})
            .then(() =>
              pendingSync.get(sessionId)?.syncId === syncId
                ? applySingleLaunchOptions(context, sessionId, input, syncId, attempt + 1)
                : false
            )
            .catch((e: unknown) => warnSync(context, 'deferred launch sync failed', sessionId, e))
          context.trackProviderOperation?.(retry)
        } else {
          const reason = flight ? 'start-flight-busy' : 'leaseMoved'
          warnSync(context, 'launch sync dropped after max retries', sessionId, reason)
        }
        return false
      }
      if (flight) {
        return defer()
      }
      const { store, adapter, agents, logger } = context.deps
      const raw = readEligibleRecord(store, sessionId, input.provider)
      const atRest = raw?.lease.claimStatus === 'released' && raw.lease.ownerProcess === null
      const record = raw && (atRest || raw.lease.claimStatus === 'live') ? raw : null
      const def = record ? agents.definition(record.provider) : undefined
      const previous = record?.options ?? {}
      const computed = record && def ? computeNextLaunchOptions(record, def, input) : null
      if (!record || !computed) {
        return false
      }
      const open = context.sessions.get(sessionId)
      // A waiting first message still opens the thread on the provider it was sent with.
      if (
        open &&
        changesCodexModelProvider(record, computed.nextOptions.model) &&
        (await oldestQueuedSubmission(open))
      ) {
        return false
      }
      let label = resolveSwitchModelDisplayLabel.bind(null, context.deps)
      const clearing = clearsToDefault(record.provider, computed.clearedKeys)
      if (clearing) {
        label = (await applyLaunchDefault(context, record, computed)) ?? label
        if (shallowOptionsEqual(previous, computed.nextOptions)) {
          return false
        }
      }
      const { nextOptions, clearedKeys, fastHandledInPlace } = computed
      const fence = record.lease.runtimeFence
      const session = context.sessions.get(sessionId)
      const preClearIds =
        session && clearedKeys.length > 0 ? await readPreClearMessageIds(session) : null
      // Mark live child before store write so delayed options-reported cannot re-seed cleared keys.
      const rollbackChild = beginChildResetUpdate(
        session?.child,
        nextOptions,
        clearedKeys,
        fastHandledInPlace
      )
      const persist = (options: Record<string, string>) =>
        store.replaceSessionOptions({ sessionId, fence, options, now: context.now() })
      const meta = { now: context.now(), by: input.changedBy, label }
      try {
        const patch = await buildLaunchOptionsPatch(record, nextOptions, meta)
        if (input.isCurrent?.() === false) {
          rollbackChild?.()
          return false
        }
        await store.replaceSessionOptions(patch)
      } catch (error) {
        rollbackChild?.()
        // Restart recovery can release an owner outside the session serializer.
        if (clearing && leaseMoved(error)) {
          return defer()
        }
        throw error
      }
      if (session) {
        const modelChanged = Boolean(nextOptions.model && nextOptions.model !== previous.model)
        if (modelChanged) {
          adapter.noteModelPick?.({ sessionId, fence })
        }
        const existing = sessionClearedOptions.get(session)
        if (existing && pruneResolvedKeys(existing.keys, nextOptions, fastHandledInPlace)) {
          sessionClearedOptions.delete(session)
        }
        if (preClearIds) {
          recordPreClearMessageIds(session, clearedKeys, preClearIds)
        }
        const nextModel = modelChanged ? nextOptions.model : undefined
        const child = session.child
        if (
          nextModel &&
          child?.phase === 'ready' &&
          !child.close &&
          child.fence === fence &&
          !childResetKeys.get(child)?.size &&
          adapter.canSetOptionWhileIdle?.({ sessionId, fence, key: 'model', value: nextModel }) ===
            true
        ) {
          const wh = { store, sessions: context.sessions }
          const confirming = confirmIdleStructuredAgentSessionOption(
            context,
            {
              sessionId,
              journal: session.journal,
              fence,
              currentWork: () => hostStructuredAgentSessionCurrentWork(wh, sessionId),
              readWork: (op) => readHostStructuredAgentSessionWork(wh, sessionId, op),
              adapter,
              agents,
              agent: record.provider,
              logger,
              persistedOptions: nextOptions,
              persistOptions: async (options) => {
                if (input.isCurrent?.() !== false) {
                  await persist(options)
                }
              },
              resolvedBy: 'bot-launch-sync',
              publish: () => context.publish(sessionId, session.journal),
              now: context.now
            },
            { key: 'model', value: nextModel }
          )
          context.trackProviderOperation?.(confirming)
          void confirming.catch((e) =>
            warnSync(context, 'idle session metadata confirm failed', sessionId, e, 'idle-option')
          )
        }
      }
      context.publishRecordNotes(sessionId)
      return true
    })
  } finally {
    if (!deferred && pendingSync.get(sessionId)?.syncId === syncId) {
      pendingSync.delete(sessionId)
    }
  }
}

// Batches at-rest records into one store commit; serializes loaded sessions individually.
export async function applyStructuredAgentSessionLaunchOptionsBatch(
  context: LaunchOptionsContext,
  sessionIds: readonly string[],
  input: LaunchOptionsInput
): Promise<void> {
  await stageOp.stageBotLaunchTargets(
    context,
    input.stageTargets,
    input.changedBy,
    input.isCurrent,
    input.onFailure
  )
  const { store, agents } = context.deps
  const def = agents.definition(input.provider)
  if (!def || sessionIds.length === 0) {
    return
  }
  const now = context.now()
  const liveIds: string[] = []
  const atRestBatch: AtRestAgentSessionOptionsReplacement[] = []
  const atRestCleared = new Map<string, string[]>()
  const label = resolveSwitchModelDisplayLabel.bind(null, context.deps)
  const meta = { now, by: input.changedBy, label, cache: new Map<string, string | undefined>() }
  const homes = new Map<string, ReturnType<NonNullable<typeof context.deps.launchAccountHome>>>()
  const lookup = { timedOut: false }
  const batch = { ...context, deps: { ...context.deps } }
  batch.deps.launchAccountHome = (r) => {
    const { executionHostId, wslDistro } = r.location
    const first = r.providerHandleChain.length === 0
    const key = JSON.stringify([r.provider, r.accountHome, executionHostId, wslDistro, first])
    const home = homes.get(key) ?? context.deps.launchAccountHome?.(r) ?? Promise.resolve(null)
    homes.set(key, home)
    return home
  }
  const busy = (id: string) =>
    context.sessions.has(id) || context.startFlights.get(id) || pendingSync.has(id)
  for (const sessionId of sessionIds) {
    if (busy(sessionId)) {
      liveIds.push(sessionId)
      continue
    }
    const record = readEligibleRecord(store, sessionId, input.provider)
    if (!record) {
      continue
    }
    if (record.lease.claimStatus !== 'released' || record.lease.ownerProcess !== null) {
      // Mid-attach/reserve or live: serialize so the update runs once the lease settles.
      liveIds.push(sessionId)
      continue
    }
    const previous = record.options ?? {}
    const computed = computeNextLaunchOptions(record, def, input)
    if (computed) {
      let patch: LaunchPatchMeta = meta
      if (clearsToDefault(record.provider, computed.clearedKeys)) {
        const label = await applyLaunchDefault(batch, record, computed, lookup)
        const lease = store.getRecord(sessionId)?.lease
        const released = lease?.claimStatus === 'released' && lease.ownerProcess === null
        if (busy(sessionId) || !released || lease.runtimeFence !== record.lease.runtimeFence) {
          liveIds.push(sessionId)
          continue
        }
        if (shallowOptionsEqual(previous, computed.nextOptions)) {
          continue
        }
        if (label) {
          patch = { now, by: input.changedBy, label }
        }
      }
      atRestBatch.push(await buildAtRestLaunchPatch(record, computed.nextOptions, previous, patch))
      if (computed.clearedKeys.length > 0) {
        atRestCleared.set(sessionId, computed.clearedKeys)
      }
    }
  }
  if (input.isCurrent?.() === false) {
    return
  }
  if (atRestBatch.length > 0) {
    try {
      const updated = new Set(await store.replaceAtRestOptions(atRestBatch))
      for (const id of updated) {
        const cleared = atRestCleared.get(id)
        if (cleared && context.sessions.has(id)) {
          await context
            .serialize(id, async () => {
              const cur = context.sessions.get(id)
              if (cur) {
                recordPreClearMessageIds(cur, cleared, await readPreClearMessageIds(cur))
              }
            })
            .catch((e: unknown) => warnSync(context, 'recording pre-clear messages failed', id, e))
        }
        context.publishRecordNotes(id)
      }
      liveIds.push(...atRestBatch.filter((e) => !updated.has(e.sessionId)).map((e) => e.sessionId))
    } catch (e: unknown) {
      input.onFailure?.()
      warnSync(context, 'at-rest launch batch failed', atRestBatch[0]!.sessionId, e)
    }
  }
  for (let i = 0; i < liveIds.length; i += 8) {
    await Promise.all(
      liveIds.slice(i, i + 8).map((id) =>
        applySingleLaunchOptions(context, id, input).catch((e: unknown) => {
          input.onFailure?.()
          warnSync(context, 'applying bot launch options failed', id, e)
        })
      )
    )
  }
}
