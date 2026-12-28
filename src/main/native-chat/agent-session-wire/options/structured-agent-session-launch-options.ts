// Apply bot-level launch options to existing structured sessions using native chat's option path.
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import { isAgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  botLaunchCatalogDeadline,
  shallowOptionsEqual,
  buildAtRestLaunchPatch,
  buildLaunchOptionsPatch,
  type AtRestAgentSessionOptionsReplacement,
  type LaunchPatchMeta,
  type LaunchOptionsStageTarget
} from '../../../runtime/agent-session/records/agent-session-record-options'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionChangeOrigin } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { structuredAgentSessionCatalogScopeOwned } from './structured-agent-session-catalog-reads'
import { resolveSwitchModelDisplayLabel } from '../operations/structured-agent-session-provider-handoff'
import * as stageOp from '../operations/structured-agent-session-target-selection'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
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

type PendingSync = { sync: PromiseWithResolvers<false>; input: LaunchOptionsInput }
const pendingSync = new Map<string, PendingSync>()
type LaunchOptionsContext = StructuredAgentSessionMutationContext & {
  publishRecordNotes: (sessionId: string) => void
}
type LaunchOptionsInput = LaunchOptionsEdit & {
  provider: string
  deadline: number
  changedBy?: AgentSessionChangeOrigin
  stageTargets?: readonly LaunchOptionsStageTarget[]
}

const defaults = ['antigravity', 'codex', 'dsh', 'grok', 'hermes', 'minimax-code', 'omp', 'pi']
const clearsToDefault = (agent: string, keys: string[]) =>
  keys.includes('model') && defaults.includes(agent)

async function applyLaunchDefault(
  { deps, sessions }: LaunchOptionsContext,
  { provider: agent, sessionId, options = {} }: AgentSessionRecord,
  deadline: number,
  change: NonNullable<ReturnType<typeof computeNextLaunchOptions>>,
  defer: () => boolean = () => true
) {
  const { nextOptions, clearedKeys } = change
  const read = async () => {
    const params = { agent, sessionId, savedOnly: true, inSessionWorkspace: true } as const
    const session = sessions.get(sessionId)
    const records = await structuredAgentSessionCatalogScopeOwned(deps, params, session)
    return (
      records?.scoped &&
      deps.modelCatalog?.prepareSaved({ ...params, records, deadline, verifiedOnly: 'launch' })
    )
  }
  const result = deps.modelCatalog && Date.now() < deadline && (await read().catch(() => undefined))
  const models = result && result.origin !== 'unknown' && !result.unavailable ? result.models : []
  const row = models.find((m) => m.isDefault)
  if (!row && Date.now() >= deadline && defer()) {
    return false
  }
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
  const label = (_: string, id?: string) =>
    resolveSwitchModelDisplayLabel(deps, agent, id, sessionId, null, models)
  return row && label
}

const warnSync = (
  ctx: LaunchOptionsContext,
  msg: string,
  sessionId: string,
  error: unknown,
  scope = 'bot-launch-sync'
) => ctx.deps.logger.warn(msg, { scope, sessionId, error })

type SessionStore = LaunchOptionsContext['deps']['store']
const readEligibleRecord = (store: SessionStore, id: string, provider: string) =>
  store.deletedChats.hasSession(id) || store.isSessionUnreadable(id)
    ? null
    : ((r) => (r?.provider === provider ? r : null))(store.getRecord(id))

const releasedFence = (record: AgentSessionRecord | null) =>
  record?.lease.claimStatus === 'released' && record.lease.ownerProcess === null
    ? record.lease.runtimeFence
    : null

const leaseMoved = (error: unknown) =>
  isAgentSessionRefusalError(error) && error.refusal.details?.reason === 'leaseMoved'

async function applySingleLaunchOptions(
  context: LaunchOptionsContext,
  sessionId: string,
  input: LaunchOptionsInput,
  sync = Promise.withResolvers<false>(),
  attempt = 0
): Promise<boolean> {
  if (attempt === 0) {
    // Carry a superseded sync's baseline so unpinned keys are not dropped.
    const pending = pendingSync.get(sessionId)
    if (pending) {
      pending.sync.resolve(false)
      const older = pending.input
      const { previousOptions: mine, ...rest } = input
      input =
        older.previousOptions && mine
          ? { ...rest, previousOptions: { ...older.previousOptions, ...mine } }
          : rest
      if (older.editedKeys && rest.editedKeys) {
        input = { ...input, editedKeys: [...older.editedKeys, ...rest.editedKeys] }
      }
    }
    pendingSync.set(sessionId, { sync, input })
  }
  const current = () => pendingSync.get(sessionId)?.sync === sync
  let deferred = false
  try {
    return await context.serialize(sessionId, async () => {
      if (!current()) {
        return false
      }
      const flight = context.startFlights.get(sessionId)
      const defer = (reason: string) => {
        if (attempt >= 3) {
          warnSync(context, 'launch sync dropped after max retries', sessionId, reason)
          return false
        }
        deferred = true
        const retry = (flight?.outcome ?? Promise.resolve())
          .catch(() => {})
          .then(() => applySingleLaunchOptions(context, sessionId, input, sync, attempt + 1))
          .catch((e: unknown) => warnSync(context, 'deferred launch sync failed', sessionId, e))
        context.trackProviderOperation?.(retry)
        return true
      }
      if (flight) {
        return defer('start-flight-busy')
      }
      const { store, adapter, agents, logger } = context.deps
      const { provider } = input
      const record = readEligibleRecord(store, sessionId, provider)
      const eligible = record?.lease.claimStatus === 'live' || releasedFence(record) !== null
      const def = agents.definition(provider)
      const previous = record?.options ?? {}
      const computed = eligible && def && computeNextLaunchOptions(previous, provider, def, input)
      if (!record || !computed) {
        return false
      }
      let label = resolveSwitchModelDisplayLabel.bind(null, context.deps)
      const clearing = clearsToDefault(record.provider, computed.clearedKeys)
      if (clearing) {
        const deadline = attempt === 0 ? input.deadline : botLaunchCatalogDeadline()
        const retry = () => current() && defer('catalog-timeout')
        const read = applyLaunchDefault(context, record, deadline, computed, retry)
        const answer = await Promise.race([read, sync.promise])
        if (answer === false || shallowOptionsEqual(previous, computed.nextOptions)) {
          return false
        }
        label = answer ?? label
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
        await store.replaceSessionOptions(await buildLaunchOptionsPatch(record, nextOptions, meta))
      } catch (error) {
        rollbackChild?.()
        // Restart recovery can release an owner outside the session serializer.
        if (clearing && leaseMoved(error)) {
          return defer('leaseMoved')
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
              persistOptions: (options) => persist(options).then(() => undefined),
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
    if (!deferred && current()) {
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
  await stageOp.stageBotLaunchTargets(context, input.stageTargets, input.changedBy)
  const { store, agents } = context.deps
  const { options, previousOptions, editedKeys, provider, deadline } = input
  const def = agents.definition(provider)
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
    const record = busy(sessionId) ? undefined : readEligibleRecord(store, sessionId, provider)
    if (record === null) {
      continue
    }
    if (!record || releasedFence(record) === null) {
      // Mid-attach/reserve or live: serialize so the update runs once the lease settles.
      liveIds.push(sessionId)
      continue
    }
    const previous = record.options ?? {}
    const computed = computeNextLaunchOptions(previous, record.provider, def, input)
    if (computed) {
      let patch: LaunchPatchMeta = meta
      if (clearsToDefault(record.provider, computed.clearedKeys)) {
        const label = await applyLaunchDefault(batch, record, input.deadline, computed)
        const moved = releasedFence(store.getRecord(sessionId)) !== record.lease.runtimeFence
        if (label === false || busy(sessionId) || moved) {
          liveIds.push(sessionId)
          continue
        }
        if (shallowOptionsEqual(previous, computed.nextOptions)) {
          continue
        }
        patch = label ? { now, by: input.changedBy, label } : meta
      }
      atRestBatch.push(await buildAtRestLaunchPatch(record, computed.nextOptions, previous, patch))
      if (computed.clearedKeys.length > 0) {
        atRestCleared.set(sessionId, computed.clearedKeys)
      }
    }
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
      warnSync(context, 'at-rest launch batch failed', atRestBatch[0]!.sessionId, e)
    }
  }
  const unpin = editedKeys?.includes('model') ?? (!previousOptions || !!previousOptions.model)
  const bounded = unpin && !options.model && defaults.includes(provider)
  const apply = (id: string) =>
    applySingleLaunchOptions(context, id, input).catch((e: unknown) =>
      warnSync(context, 'applying bot launch options failed', id, e)
    )
  for (let i = 0; i < liveIds.length; i += 8) {
    const work = Promise.all(liveIds.slice(i, i + 8).map(apply))
    if (!bounded) {
      await work
    } else if (!(await awaitWithinDeadline(work, deadline, Date.now)).ok) {
      context.trackProviderOperation?.(work)
    }
  }
}
