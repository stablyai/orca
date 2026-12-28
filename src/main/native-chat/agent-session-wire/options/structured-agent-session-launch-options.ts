// Apply bot-level launch options to existing structured sessions using native chat's option path.
import {
  shallowOptionsEqual,
  buildAtRestLaunchPatch,
  buildLaunchOptionsPatch,
  type AtRestAgentSessionOptionsReplacement,
  type LaunchOptionsStageTarget
} from '../../../runtime/agent-session/records/agent-session-record-options'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionChangeOrigin } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { structuredAgentSessionCatalogScopeOwned } from './structured-agent-session-catalog-reads'
import { switchModelDisplayLabel } from '../operations/structured-agent-session-provider-handoff'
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

const pendingSync = new Map<string, { syncId: number; input: LaunchOptionsInput }>()
let nextSyncId = 0
// Only these agents supply a usable launch default. Codex follows the account default.
const DEFAULT_AGENTS = [
  'antigravity',
  'codex',
  'dsh',
  'grok',
  'hermes',
  'minimax-code',
  'omp',
  'pi'
]

type LaunchOptionsContext = StructuredAgentSessionMutationContext & {
  publishRecordNotes: (sessionId: string) => void
}
type LaunchOptionsInput = LaunchOptionsEdit & {
  provider: string
  changedBy?: AgentSessionChangeOrigin
  stageTargets?: readonly LaunchOptionsStageTarget[]
}

async function resolveNextLaunchOptions(
  context: LaunchOptionsContext,
  record: AgentSessionRecord,
  def: Parameters<typeof computeNextLaunchOptions>[2],
  input: LaunchOptionsInput
) {
  const previous = record.options ?? {}
  const { provider: agent, sessionId } = record
  const computed = computeNextLaunchOptions(previous, agent, def, input)
  if (!computed) {
    return null
  }
  const { nextOptions, clearedKeys } = computed
  const resolveDefault = clearedKeys.includes('model') && DEFAULT_AGENTS.includes(agent)
  const { deps, sessions } = context
  const needsLabels = input.changedBy && previous.model !== nextOptions.model
  const read = async () => {
    const params = { agent, sessionId, savedOnly: true, inSessionWorkspace: true } as const
    const session = sessions.get(sessionId)
    const records = await structuredAgentSessionCatalogScopeOwned(deps, params, session)
    if (!records?.scoped) {
      return
    }
    const verifiedOnly = resolveDefault && 'launch'
    const listing = await deps.modelCatalog?.read({ ...params, records, verifiedOnly })
    return !listing || listing.origin === 'unknown' || (resolveDefault && listing.unavailable)
      ? undefined
      : listing.models
  }
  const models =
    deps.modelCatalog && (resolveDefault || needsLabels)
      ? await read().catch(() => undefined)
      : undefined
  if (resolveDefault) {
    const row = models?.find((m) => m.isDefault)
    if (row) {
      nextOptions.model = row.id
      if (row.declaredDefaultEffort) {
        nextOptions.effort ??= row.declaredDefaultEffort
      }
    } else if (agent === 'antigravity' || agent === 'codex') {
      nextOptions.model = previous.model
      if (previous.effort !== undefined) {
        nextOptions.effort = previous.effort
      } else {
        delete nextOptions.effort
      }
    }
    if (shallowOptionsEqual(previous, nextOptions)) {
      return null
    }
    computed.clearedKeys = clearedKeys.filter((key) => nextOptions[key] === undefined)
  }
  const label = async (_agent: string, id?: string) => switchModelDisplayLabel(agent, id, models)
  return { ...computed, label }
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
      if (pendingSync.get(sessionId)?.syncId !== syncId) {
        return false
      }
      const flight = context.startFlights.get(sessionId)
      if (flight) {
        if (attempt < 3) {
          deferred = true
          // Never hold bots.update on a slow/hung start; re-apply once the flight settles.
          const retry = flight.outcome
            .catch(() => {})
            .then(() =>
              pendingSync.get(sessionId)?.syncId === syncId
                ? applySingleLaunchOptions(context, sessionId, input, syncId, attempt + 1)
                : false
            )
            .catch((e: unknown) => warnSync(context, 'deferred launch sync failed', sessionId, e))
          context.trackProviderOperation?.(retry)
        } else {
          warnSync(context, 'launch sync dropped after max retries', sessionId, 'start-flight-busy')
        }
        return false
      }
      const { store, adapter, agents, logger } = context.deps
      const raw = readEligibleRecord(store, sessionId, input.provider)
      const atRest = raw?.lease.claimStatus === 'released' && raw.lease.ownerProcess === null
      const record = raw && (atRest || raw.lease.claimStatus === 'live') ? raw : null
      const def = record ? agents.definition(record.provider) : undefined
      const previous = record?.options ?? {}
      const computed =
        record && def ? await resolveNextLaunchOptions(context, record, def, input) : null
      if (!record || !computed) {
        return false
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
      const meta = { now: context.now(), by: input.changedBy, label: computed.label }
      try {
        await store.replaceSessionOptions(await buildLaunchOptionsPatch(record, nextOptions, meta))
      } catch (error) {
        rollbackChild?.()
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
  await stageOp.stageBotLaunchTargets(context, input.stageTargets, input.changedBy)
  const { store, agents } = context.deps
  const def = agents.definition(input.provider)
  if (!def || sessionIds.length === 0) {
    return
  }
  const now = context.now()
  const liveIds: string[] = []
  const atRestBatch: AtRestAgentSessionOptionsReplacement[] = []
  const atRestCleared = new Map<string, string[]>()
  for (const sessionId of sessionIds) {
    if (
      context.sessions.has(sessionId) ||
      context.startFlights.get(sessionId) ||
      pendingSync.has(sessionId)
    ) {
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
    const computed = await resolveNextLaunchOptions(context, record, def, input)
    if (computed) {
      const meta = { now, by: input.changedBy, label: computed.label }
      atRestBatch.push(await buildAtRestLaunchPatch(record, computed.nextOptions, previous, meta))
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
  for (let i = 0; i < liveIds.length; i += 8) {
    await Promise.all(
      liveIds
        .slice(i, i + 8)
        .map((id) =>
          applySingleLaunchOptions(context, id, input).catch((e: unknown) =>
            warnSync(context, 'applying bot launch options failed', id, e)
          )
        )
    )
  }
}
