import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import {
  readSavedUsageLimitSweepCut,
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { sameAccountHome } from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { isSharedOpenCodeAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { createAutomaticSwitchNoteWriter } from '../structured-agent-session-orca-note'
import {
  createAccountSwitchVerdicts,
  eligibleAccountSwitchCut
} from './structured-agent-session-switch-verdicts'

import { trackChatAccountSwitchAttempt } from '../../../telemetry/automatic-account-switch-telemetry'
import { takeDeferredSwitchCuts } from './structured-agent-session-switch-eligibility'

/** One batch per adapter: agents that share an account pool (OpenCode and OpenCode 2) map to one
 *  adapter, so their cuts are decided together and one limit can't rotate past another's choice. */
export function switchBatches(
  adapters: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>,
  cuts: ReadonlyMap<AutomaticSwitchProvider, readonly AutomaticAccountSwitchCut[]>
) {
  const batches = new Map<AutomaticSwitchAdapter, AutomaticAccountSwitchCut[]>()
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
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>,
  reobserveTurnEnd: (id: string) => void | Promise<void>
) {
  const { store, usageLimitAutoContinue: auto, logger, journalDatabase } = context.deps
  const warn = (error: unknown) =>
    logger.warn('automatic account switch failed', { scope: 'usage-limit-continue', error })
  // Skip re-probing unchanged cuts across 10s sweeps until state changes or backoff elapses.
  const UNCHANGED_SKIP_MS = 300_000
  const FAILURE_SKIP_MS = 60_000
  const skipped = new Map<AutomaticSwitchProvider, { stamp: string; until: number }>()
  const deferredNotes = new Map<
    string,
    { result: Extract<AutomaticAccountSwitchResult, AutomaticAccountSwitchCut>; label: string }
  >()
  const verdicts = createAccountSwitchVerdicts(context, reobserveTurnEnd, warn, readLoadedCut)
  const notes = createAutomaticSwitchNoteWriter(host, (id) => isUsageLimitChatOpen(store, id), warn)
  const begin = (
    isMovedBySwitch: (id: string, cut: HostUsageLimitCut) => boolean,
    scopedSessionIds?: ReadonlySet<string>
  ) => {
    const active = verdicts.active
    const fallback = () =>
      verdicts.hasPending()
        ? { collect: () => {}, apply: () => verdicts.releasePending(scopedSessionIds) }
        : undefined
    const adapters = auto?.automaticSwitchAdapters
    if (!adapters?.size || !active()) {
      return fallback()
    }
    const after = new Map<AutomaticSwitchProvider, number>()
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
    const cuts = new Map<AutomaticSwitchProvider, AutomaticAccountSwitchCut[]>()
    let acquireCommit:
      | { id: string; provider: AutomaticSwitchProvider; signal?: AbortSignal }
      | undefined
    const isCurrent = ({ id, record, cut }: AutomaticAccountSwitchCut) => {
      const live = record ? store.getRecord(id) : null
      return (
        record !== undefined &&
        active() &&
        !verdicts.cancelling(id, cut) &&
        (acquireCommit?.provider !== record.provider || !acquireCommit.signal?.aborted) &&
        live !== null &&
        live.provider === record.provider &&
        live.location.executionHostId === record.location.executionHostId &&
        live.location.workspaceId === record.location.workspaceId &&
        live.location.wslDistro === record.location.wslDistro &&
        live.lease?.runtimeFence === record.lease?.runtimeFence &&
        live.launchedAccount?.fence === record.launchedAccount?.fence &&
        live.launchedAccount?.accountId === record.launchedAccount?.accountId &&
        (live.launchedAccount?.accountHome === record.launchedAccount?.accountHome ||
          (live.launchedAccount?.accountHome !== undefined &&
            record.launchedAccount?.accountHome !== undefined &&
            sameAccountHome(
              live.launchedAccount.accountHome,
              record.launchedAccount.accountHome
            ))) &&
        sameAccountHome(live.accountHome, record.accountHome) &&
        live.launchDirectory === record.launchDirectory &&
        isDeepStrictEqual(live.providerHandleChain, record.providerHandleChain) &&
        live.options?.model === record.options?.model &&
        isUsageLimitChatOpen(store, id) &&
        !cancelsCut(live.usageLimitContinueCancel, cut) &&
        !auto?.isSupersededRun?.(
          id,
          cut.turnEndedAt,
          acquireCommit?.id === id ? 'refresh' : undefined
        ) &&
        !auto?.isWorkspaceAsleep(live.location.workspaceId, live.location.executionHostId)
      )
    }
    return {
      collect: (id: string, cut: HostUsageLimitCut) => {
        const entry = eligibleAccountSwitchCut(
          context.deps,
          id,
          cut,
          active(),
          verdicts.cancelling,
          after
        )
        if (entry?.record && isCurrent(entry)) {
          const list = cuts.get(entry.record.provider) ?? []
          list.push(entry)
          cuts.set(entry.record.provider, list)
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
          const candidateKeys = candidates.map((c) => automaticSwitchCutIdentity(c.id, c.cut))
          const now = context.now()
          const stamp = `${currentAfter}|${adapter.stateKey(now)}|${candidates
            .map((c, i) =>
              c.onward ? `${candidateKeys[i]}:onward:${c.onward.accountId}` : candidateKeys[i]
            )
            .join(',')}`
          const record = (m?: Extract<typeof result, AutomaticAccountSwitchCut>) =>
            verdicts.recordCandidates(candidates, m, isMovedBySwitch, processedKeys, released)
          const prior = skipped.get(provider)
          if (prior && prior.stamp === stamp && now < prior.until) {
            record()
            continue
          }
          const commitAtCut = <T>(trigger: AutomaticAccountSwitchCut, run: () => Promise<T>) =>
            context.serialize(trigger.id, async () => {
              const guard = adapter.holdsAcquire
                ? context.acquireAborts.begin(trigger.id)
                : undefined
              acquireCommit = { id: trigger.id, provider, signal: guard?.signal }
              try {
                const read = await (context.sessions.has(trigger.id)
                  ? readLoadedCut(trigger.id)
                  : readSavedUsageLimitSweepCut(journalDatabase, trigger.id))
                if (!read || read.fence !== trigger.cut.fence || !isCurrent(trigger)) {
                  return undefined
                }
                const sameSignedOut = trigger.onward
                  ? read.signedOut?.at === trigger.onward.signedOutAt
                  : !read.signedOut
                const currentCut =
                  sameSignedOut &&
                  read.chain === 0 &&
                  read.turnEndedAt === trigger.cut.turnEndedAt &&
                  usageLimitContinueIdentity(read) === usageLimitContinueIdentity(trigger.cut)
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
          const result = await adapter
            .switch({ provider, hostId: store.hostId, cuts: candidates, isCurrent, commitAtCut })
            .catch((error) => {
              failed = true
              warn(error)
              return undefined
            })
          const moved = result && !('reasons' in result) ? result : undefined
          const decided = takeDeferredSwitchCuts(result, candidates, candidateKeys, deferredKeys)
          trackChatAccountSwitchAttempt(provider, store.hostId, decided, result, failed)
          const canNote = (cut: AutomaticAccountSwitchCut) =>
            cut.cut.turnEndedAt > adapter.after() && isCurrent(cut)
          const wroteReasons =
            result && 'reasons' in result && active()
              ? await notes.writeResult(result, adapter.label, canNote)
              : true
          if (moved) {
            const movedList = moved.handled?.length ? moved.handled : [moved]
            movedAny ||= movedList.some((c) => !verdicts.wasSwitched(c.id, c.cut))
            skipped.delete(provider)
            record(moved)
            if (active()) {
              if (isSharedOpenCodeAccountHome(moved.home)) {
                for (const cut of movedList) {
                  deferredNotes.set(`${cut.id}\0${cut.cut.turnItemId}`, {
                    result: { ...moved, handled: [cut] },
                    label: adapter.label
                  })
                }
                if (moved.skippedReasons?.length) {
                  await notes.writeResult({ reasons: moved.skippedReasons }, adapter.label, canNote)
                }
              } else {
                await notes.writeResult(moved, adapter.label, canNote)
              }
            }
          } else {
            if (wroteReasons && adapter.idle() && (failed || adapter.after() === currentAfter)) {
              skipped.set(provider, {
                stamp,
                until: now + (failed ? FAILURE_SKIP_MS : UNCHANGED_SKIP_MS)
              })
            }
            verdicts.recordCandidates(decided, undefined, isMovedBySwitch, processedKeys, released)
          }
        }
        await verdicts.reconcilePass(pendingAtStart, processedKeys, deferredKeys, released, {
          scopedSessionIds
        })
        return movedAny
      }
    }
  }
  const pruneNotes = (keep: (id: string) => boolean) =>
    [...deferredNotes.keys()].forEach(
      (k) => !keep(k.slice(0, k.indexOf('\0'))) && deferredNotes.delete(k)
    )
  return {
    ...verdicts,
    releaseSwitched: (...args: Parameters<typeof verdicts.releaseSwitched>) => {
      pruneNotes((k) => k !== args[0])
      return verdicts.releaseSwitched(...args)
    },
    releaseSwitchedExcept: (...args: Parameters<typeof verdicts.releaseSwitchedExcept>) => {
      const [id, cut] = args
      if (cut === null && [...deferredNotes.keys()].some((k) => k.startsWith(`${id}\0`))) {
        return Promise.resolve()
      }
      if (cut === null) {
        pruneNotes((k) => k !== id)
      }
      return verdicts.releaseSwitchedExcept(id, cut)
    },
    retain: (shown: ReadonlySet<string>) => {
      pruneNotes((id) => shown.has(id))
      verdicts.retain(shown)
    },
    confirmContinued: (...args: Parameters<typeof verdicts.confirmContinued>) => {
      verdicts.confirmContinued(...args)
      const key = `${args[0]}\0${args[1].turnItemId}`
      const pending = deferredNotes.get(key)
      if (pending) {
        deferredNotes.delete(key)
        void notes.writeResult(pending.result, pending.label, () => false).catch(warn)
      }
    },
    failSwitched: (...args: Parameters<typeof verdicts.failSwitched>) => {
      deferredNotes.delete(`${args[0]}\0${args[1].turnItemId}`)
      return verdicts.failSwitched(...args)
    },
    clear: () => {
      deferredNotes.clear()
      verdicts.clear()
    },
    begin
  }
}
