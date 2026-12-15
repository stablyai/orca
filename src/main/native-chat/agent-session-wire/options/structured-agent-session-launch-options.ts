// Apply bot-level launch options to existing structured sessions using native chat's option path.
import {
  shallowOptionsEqual,
  type AtRestAgentSessionOptionsReplacement
} from '../../../runtime/agent-session/records/agent-session-record-options'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentDefinition } from '../providers/structured-agent-definition'
import {
  beginChildResetUpdate,
  invalidateChildLaunchOptions,
  pruneResolvedKeys,
  readPreClearMessageIds,
  recordPreClearMessageIds,
  sessionClearedOptions
} from './structured-agent-session-launch-reset'
import { reconcileBotLaunchEffort } from './structured-agent-session-launch-effort'

const LAUNCH_SEED_KEY_SET: ReadonlySet<string> = new Set(STRUCTURED_LAUNCH_SEED_OPTION_IDS)
const pendingSync = new Map<string, { syncId: number; input: LaunchOptionsInput }>()
let nextSyncId = 0
type LaunchOptionsContext = StructuredAgentSessionMutationContext & {
  publishRecordNotes: (sessionId: string) => void
}
type LaunchOptionsInput = {
  provider: string
  options: Readonly<Record<string, string>>
  previousOptions?: Readonly<Record<string, string>>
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

async function computeNextLaunchOptions(
  deps: LaunchOptionsContext['deps'],
  record: AgentSessionRecord,
  { restingOptions }: StructuredAgentDefinition,
  { options, previousOptions: prevLaunch }: LaunchOptionsInput
) {
  const previous = record.options ?? {}
  const accepts = restingOptions.acceptsKey
  const overridden = (key: string): boolean =>
    (key === 'model' || key === 'effort') &&
    record.launchOptionOverrides?.[key] === true &&
    previous[key] !== undefined
  const nextModel = overridden('model')
    ? previous.model
    : accepts('model')
      ? options.model
      : undefined
  const modelCleared = prevLaunch?.model !== undefined && nextModel === undefined
  const modelChanged = nextModel !== undefined && nextModel !== previous.model
  const configuredEffort = accepts('effort') ? options.effort : undefined
  const effortOverride = overridden('effort') ? previous.effort : undefined
  const reconcileEffort =
    ((modelChanged || modelCleared) && Boolean(effortOverride ?? configuredEffort)) ||
    (!effortOverride &&
      configuredEffort !== undefined &&
      overridden('model') &&
      nextModel !== options.model)
  const { effort, clearEffortOverride } = reconcileEffort
    ? await reconcileBotLaunchEffort(
        deps.modelCatalog,
        record,
        restingOptions,
        nextModel,
        effortOverride,
        configuredEffort
      )
    : { effort: effortOverride ?? configuredEffort }
  const nextOptions = Object.fromEntries(
    Object.entries(previous).filter(([key]) => !LAUNCH_SEED_KEY_SET.has(key))
  )
  const clearedKeys: string[] = []
  const fastHandledInPlace = unpickedFastModeIsOff(record.provider) && accepts('fastMode')
  for (const key of STRUCTURED_LAUNCH_SEED_OPTION_IDS) {
    const next =
      key === 'effort'
        ? effort
        : overridden(key)
          ? previous[key]
          : accepts(key)
            ? options[key]
            : undefined
    const wasPinned = prevLaunch ? prevLaunch[key] !== undefined : previous[key] !== undefined
    if (next !== undefined) {
      nextOptions[key] = next
    } else if (
      wasPinned ||
      (key !== 'model' && (modelCleared || modelChanged)) ||
      (key === 'effort' && reconcileEffort)
    ) {
      if (previous[key] !== undefined && !(key === 'fastMode' && fastHandledInPlace)) {
        clearedKeys.push(key)
      }
    } else if (previous[key] !== undefined) {
      nextOptions[key] = previous[key]
    }
  }
  return !clearEffortOverride && shallowOptionsEqual(previous, nextOptions)
    ? null
    : { nextOptions, clearedKeys, fastHandledInPlace, clearEffortOverride }
}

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
      const { store, adapter, agents } = context.deps
      const raw = readEligibleRecord(store, sessionId, input.provider)
      const atRest = raw?.lease.claimStatus === 'released' && raw.lease.ownerProcess === null
      const record = raw && (atRest || raw.lease.claimStatus === 'live') ? raw : null
      const def = record ? agents.definition(record.provider) : undefined
      const previous = record?.options ?? {}
      const computed =
        record && def ? await computeNextLaunchOptions(context.deps, record, def, input) : null
      if (!record || !computed) {
        return false
      }
      const { nextOptions, clearedKeys, fastHandledInPlace, clearEffortOverride } = computed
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
        store.replaceSessionOptions({
          sessionId,
          fence,
          options,
          clearEffortOverride,
          now: context.now()
        })
      try {
        await persist(nextOptions)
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
        if (nextOptions.model !== previous.model || nextOptions.effort !== previous.effort) {
          invalidateChildLaunchOptions(session.child)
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
    const computed = await computeNextLaunchOptions(context.deps, record, def, input)
    if (computed) {
      atRestBatch.push({
        sessionId,
        fence: record.lease.runtimeFence,
        expectedUpdatedAt: record.updatedAt,
        expectedLaunchOptionOverrides: record.launchOptionOverrides,
        expectedOptions: previous,
        options: computed.nextOptions,
        clearEffortOverride: computed.clearEffortOverride,
        now
      })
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
