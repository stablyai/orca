import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import * as chain from './structured-agent-session-usage-limit-chain'
import * as disp from './structured-agent-session-usage-limit-disposition'
import { sameAccountHome } from './structured-agent-session-usage-limit-relaunch'
import type * as adp from '../../../providers/accounts/automatic-switch-adapter'
import { createAutomaticSwitchNoteWriter } from '../structured-agent-session-orca-note'
import * as verd from './structured-agent-session-switch-verdicts'
import type { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import { createChatSwitchTelemetryPass } from '../../../telemetry/automatic-account-switch-chat-telemetry'
import * as elig from './structured-agent-session-switch-eligibility'

export function switchBatches(
  adapters: ReadonlyMap<adp.AutomaticSwitchProvider, adp.AutomaticSwitchAdapter>,
  cuts: ReadonlyMap<adp.AutomaticSwitchProvider, readonly adp.AutomaticAccountSwitchCut[]>
) {
  const batches = new Map<adp.AutomaticSwitchAdapter, adp.AutomaticAccountSwitchCut[]>()
  for (const [key, adapter] of adapters) {
    batches.set(adapter, [...(batches.get(adapter) ?? []), ...(cuts.get(key) ?? [])])
  }
  return [...batches].map(([adapter, list]) => ({
    provider: adapter.provider,
    adapter,
    cuts: list
  }))
}

export function createAccountSwitchController(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  readLoadedCut: (id: string) => Promise<chain.HostUsageLimitCut | null>,
  reobserveTurnEnd: (id: string) => void | Promise<void>
) {
  const { store, usageLimitAutoContinue: auto, logger, journalDatabase } = context.deps
  const warn = (error: unknown) =>
    logger.warn('automatic account switch failed', { scope: 'usage-limit-continue', error })
  // Skip re-probing unchanged cuts across 10s sweeps until state changes or backoff elapses.
  const UNCHANGED_SKIP_MS = 300_000
  const FAILURE_SKIP_MS = 60_000
  const skipped = new Map<adp.AutomaticSwitchProvider, { stamp: string; until: number }>()
  const verdicts = verd.createAccountSwitchVerdicts(context, reobserveTurnEnd, warn, readLoadedCut)
  const isOpen = (id: string) => disp.isUsageLimitChatOpen(store, id)
  const notes = createAutomaticSwitchNoteWriter(host, isOpen, warn)
  let limitReached: AutomaticSwitchLimitReachedDeduper | undefined
  const begin = (
    isMovedBySwitch: (id: string, cut: chain.HostUsageLimitCut) => boolean,
    attributionCurrent: (id: string) => boolean,
    scopedSessionIds?: ReadonlySet<string>
  ) => {
    const active = verdicts.active
    const tel = createChatSwitchTelemetryPass(
      limitReached,
      context.deps,
      verdicts.cancelling,
      active,
      context.now
    )
    const fallback = () =>
      tel.fallback(verdicts.hasPending, () => verdicts.releasePending(scopedSessionIds))
    const adapters = auto?.automaticSwitchAdapters
    if (!adapters?.size || !active()) {
      return fallback()
    }
    const after = new Map<adp.AutomaticSwitchProvider, number>()
    for (const [provider, adapter] of adapters) {
      const floor = adapter.after()
      if (Number.isFinite(floor)) {
        after.set(provider, floor)
      }
    }
    if (!after.size) {
      return fallback()
    }
    const pendingAtStart = verdicts.snapshotPending()
    const cuts = new Map<adp.AutomaticSwitchProvider, adp.AutomaticAccountSwitchCut[]>()
    let acquireCommit:
      | { id: string; provider: adp.AutomaticSwitchProvider; signal?: AbortSignal }
      | undefined
    const isCurrent = ({ id, record: rec, cut }: adp.AutomaticAccountSwitchCut) => {
      const live = rec ? store.getRecord(id) : null
      if (!rec || !live || !active() || verdicts.cancelling(id, cut)) {
        return false
      }
      const [la, ra, ll, rl] = [
        live.launchedAccount,
        rec.launchedAccount,
        live.location,
        rec.location
      ]
      const sameLaunchHome =
        la?.accountHome === ra?.accountHome ||
        Boolean(
          la?.accountHome && ra?.accountHome && sameAccountHome(la.accountHome, ra.accountHome)
        )
      const asleep = auto?.isWorkspaceAsleep(
        ll.workspaceId,
        ll.executionHostId,
        live.sleptAt === undefined
      )
      const supMode = acquireCommit?.id === id ? 'refresh' : undefined
      return (
        (acquireCommit?.provider !== rec.provider || !acquireCommit.signal?.aborted) &&
        live.provider === rec.provider &&
        ll.executionHostId === rl.executionHostId &&
        ll.workspaceId === rl.workspaceId &&
        ll.wslDistro === rl.wslDistro &&
        live.lease?.runtimeFence === rec.lease?.runtimeFence &&
        la?.fence === ra?.fence &&
        la?.accountId === ra?.accountId &&
        sameLaunchHome &&
        sameAccountHome(live.accountHome, rec.accountHome) &&
        live.launchDirectory === rec.launchDirectory &&
        isDeepStrictEqual(live.providerHandleChain, rec.providerHandleChain) &&
        live.options?.model === rec.options?.model &&
        isOpen(id) &&
        !disp.cancelsCut(live.usageLimitContinueCancel, cut) &&
        !auto?.isSupersededRun?.(id, cut.turnEndedAt, supMode) &&
        !asleep
      )
    }
    return {
      collect: (id: string, cut: chain.HostUsageLimitCut) => {
        tel.noteSeen(id, cut)
        const e = verd.eligibleAccountSwitchCut(
          context.deps,
          id,
          cut,
          active(),
          verdicts.cancelling,
          after
        )
        if (e?.record && isCurrent(e)) {
          const list = cuts.get(e.record.provider) ?? []
          list.push(e)
          cuts.set(e.record.provider, list)
        }
      },
      apply: async () => {
        await notes.flush(active)
        const released = new Set<string>()
        const deferredKeys = new Set<string>()
        const processedKeys = new Set<string>()
        let movedAny = false
        for (const { provider, adapter, cuts: batch } of switchBatches(adapters, cuts)) {
          const currentAfter = adapter.after()
          const candidates = batch.filter(
            (candidate) => candidate.cut.turnEndedAt > currentAfter && isCurrent(candidate)
          )
          if (!candidates.length || !active()) {
            skipped.delete(provider)
            continue
          }
          const candidateKeys = candidates.map((c) => elig.switchVerdictCutKey(c.id, c.cut))
          const now = context.now()
          const stamp = `${currentAfter}|${adapter.stateKey(now)}|${candidates
            .map((c, i) =>
              c.onward
                ? `${candidateKeys[i]}:onward:${c.onward.accountId}:${c.onward.cause ?? 'signed-out'}:${c.onward.signedOutAt}`
                : candidateKeys[i]
            )
            .join(',')}`
          const record = (
            batchCuts: readonly adp.AutomaticAccountSwitchCut[],
            moved?: Extract<typeof result, adp.AutomaticAccountSwitchCut>,
            movedOut?: Set<string>
          ) => {
            const moveFor = (c: adp.AutomaticAccountSwitchCut) =>
              isCurrent(c) && (attributionCurrent(c.id) ? isMovedBySwitch(c.id, c.cut) : 'defer')
            const changed = verdicts.recordCandidates(
              batchCuts,
              moved,
              moveFor,
              deferredKeys,
              processedKeys,
              released,
              movedOut
            )
            movedAny ||= changed
          }
          const batchBase = { provider, adapter, deferredKeys, isCurrent, now }
          const prior = skipped.get(provider)
          if (prior && prior.stamp === stamp && now < prior.until) {
            const followed = new Set<string>()
            record(candidates, undefined, followed)
            if (followed.size) {
              const dec = candidates.filter((c) =>
                followed.has(elig.switchVerdictCutKey(c.id, c.cut))
              )
              tel.trackBatch({ ...batchBase, decided: dec, movedByRecord: followed })
            }
            continue
          }
          const commitAtCut = <T>(trigger: adp.AutomaticAccountSwitchCut, run: () => Promise<T>) =>
            context.serialize(trigger.id, async () => {
              const guard = adapter.holdsAcquire
                ? context.acquireAborts.begin(trigger.id)
                : undefined
              acquireCommit = { id: trigger.id, provider, signal: guard?.signal }
              try {
                const read = await (context.sessions.has(trigger.id)
                  ? readLoadedCut(trigger.id)
                  : chain.readSavedUsageLimitSweepCut(journalDatabase, trigger.id))
                if (!read || read.fence !== trigger.cut.fence || !isCurrent(trigger)) {
                  return undefined
                }
                const sameSignedOut = trigger.onward
                  ? read.signedOut?.at === trigger.onward.signedOutAt &&
                    read.signedOut.fence === trigger.cut.signedOut?.fence &&
                    (read.signedOut.cause ?? 'signed-out') ===
                      (trigger.onward.cause ?? 'signed-out') &&
                    read.signedOut.resetsAt === trigger.onward.resetsAt
                  : !read.signedOut
                const currentCut =
                  sameSignedOut &&
                  read.chain === trigger.cut.chain &&
                  read.switchOnly === trigger.cut.switchOnly &&
                  read.turnEndedAt === trigger.cut.turnEndedAt &&
                  chain.usageLimitContinueIdentity(read) ===
                    chain.usageLimitContinueIdentity(trigger.cut)
                return currentCut ? await run() : undefined
              } finally {
                guard?.end()
                acquireCommit = undefined
              }
            })
          if (!adapter.idle()) {
            candidateKeys.forEach((key) => deferredKeys.add(key))
            continue
          }
          let failed = false
          const rawResult = await adapter
            .switch({ provider, hostId: store.hostId, cuts: candidates, isCurrent, commitAtCut })
            .catch((error) => {
              failed = true
              warn(error)
              return undefined
            })
          const stopReason = rawResult && 'stopped' in rawResult ? rawResult.stopped : undefined
          const result = rawResult && !('stopped' in rawResult) ? rawResult : undefined
          const moved = result && !('reasons' in result) ? result : undefined
          const decided = elig.takeDeferredSwitchCuts(
            result,
            candidates,
            candidateKeys,
            deferredKeys
          )
          const canNote = (cut: adp.AutomaticAccountSwitchCut) =>
            cut.cut.turnEndedAt > adapter.after() &&
            isCurrent(cut) &&
            (!!moved || attributionCurrent(cut.id))
          const wroteReasons =
            result && 'reasons' in result && active()
              ? await notes.writeResult(result, adapter.label, canNote)
              : true
          const movedByRecord = new Set<string>()
          if (moved) {
            skipped.delete(provider)
            record(candidates, moved, movedByRecord)
            if (active()) {
              await notes.writeResult(moved, adapter.label, canNote)
            }
          } else {
            if (wroteReasons && adapter.idle() && (failed || adapter.after() === currentAfter)) {
              const until = now + (failed ? FAILURE_SKIP_MS : UNCHANGED_SKIP_MS)
              skipped.set(provider, { stamp, until })
            }
            record(decided, undefined, movedByRecord)
          }
          tel.trackBatch({ ...batchBase, decided, movedByRecord, result, stopReason, failed })
        }
        tel.emitUnseen(deferredKeys, after)
        await verdicts.reconcilePass(pendingAtStart, processedKeys, deferredKeys, released, {
          scopedSessionIds
        })
        return movedAny
      }
    }
  }
  return {
    ...verdicts,
    bind: (next: verd.AccountSwitchRuntimeHooks, deduper?: AutomaticSwitchLimitReachedDeduper) => {
      limitReached = deduper
      verdicts.bind(next)
    },
    begin
  }
}
