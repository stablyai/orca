import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
export { startStructuredAgentSessionIdleCompaction as startIdleCompaction } from './structured-agent-session-idle-compaction'
import {
  readMigratedSavedUsageLimitCut,
  readSavedUsageLimitSweepCut,
  readUsageLimitCandidateSessions,
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import {
  sameAccountHome,
  usageLimitCutLaunch
} from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { buildOnwardSwitchCut } from '../../../providers/accounts/automatic-switch-onward-cuts'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { createAutomaticSwitchNoteWriter } from '../structured-agent-session-orca-note'
import {
  isAccountSwitchCandidateCut,
  sendSettlingHold,
  switchTakesCut,
  type SwitchPassResult
} from './structured-agent-session-usage-limit-switch-hold'
export {
  usageLimitDeliveryHooks as deliveryHooks,
  withSwitchHoldAdmission as heldAdmission
} from './structured-agent-session-usage-limit-switch-hold'

export type UsageLimitSweepDeps = UsageLimitContinueDeps & {
  beginAccountSwitch?: ReturnType<typeof beginAccountSwitch>
  /** Sync: the sweep's switch filter would take this cut now. */
  switchCandidate?: (id: string, cut: HostUsageLimitCut) => boolean
  /** Republishes a chat's status and turn end. */
  reobserve?: (id: string) => void
  /** Forwards a pre-restart cut's recorded failure to the chat's mail readers once more. */
  replayTurnFailure?: (id: string, turnItemId: string) => Promise<void>
}

function beginAccountSwitch(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>
) {
  const { store, usageLimitAutoContinue: auto, logger, journalDatabase } = context.deps
  const warn = (error: unknown) =>
    logger.warn('automatic account switch failed', { scope: 'usage-limit-continue', error })
  // Skip re-probing unchanged cuts across 10s sweeps until state changes or backoff elapses.
  const UNCHANGED_SKIP_MS = 300_000
  const FAILURE_SKIP_MS = 60_000
  const skipped = new Map<AutomaticSwitchProvider, { stamp: string; until: number }>()
  const notes = createAutomaticSwitchNoteWriter(host, (id) => isUsageLimitChatOpen(store, id), warn)
  return (running: () => boolean, cancelling: (id: string, cut: HostUsageLimitCut) => boolean) => {
    const active = () => running() && auto?.isAccountSwitchingEnabled?.() === true
    if (!auto?.automaticSwitchAdapters?.size || !active()) {
      return
    }
    const adapters = auto.automaticSwitchAdapters
    const after = new Map<AutomaticSwitchProvider, number>()
    for (const [provider, adapter] of adapters) {
      const floor = adapter.after()
      if (Number.isFinite(floor)) {
        after.set(provider, floor)
      }
    }
    if (!after.size) {
      return
    }
    const cuts = new Map<AutomaticSwitchProvider, AutomaticAccountSwitchCut[]>()
    let acquireCommit: { provider: AutomaticSwitchProvider; signal: AbortSignal } | undefined
    const isCurrent = ({ id, record, cut }: AutomaticAccountSwitchCut) => {
      if (!record) {
        return false
      }
      const live = store.getRecord(id)
      return (
        active() &&
        !cancelling(id, cut) &&
        (acquireCommit?.provider !== record.provider || !acquireCommit.signal.aborted) &&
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
        !auto.isWorkspaceAsleep(live.location.workspaceId, live.location.executionHostId)
      )
    }
    return {
      collect: (id: string, cut: HostUsageLimitCut) => {
        const { turnEndedAt } = cut
        const record = store.getRecord(id)
        if (!record || !turnEndedAt || !isAccountSwitchCandidateCut(store, after, id, cut)) {
          return
        }
        const entry = cut.signedOut
          ? buildOnwardSwitchCut(
              id,
              record,
              { ...cut, turnEndedAt },
              automaticSwitchCutIdentity(id, cut),
              adapters.get(record.provider)
            )
          : (() => {
              const { home, accountId } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
              return home
                ? {
                    id,
                    record,
                    cut: { ...cut, turnEndedAt },
                    home,
                    ...(accountId !== undefined ? { launchedAccountId: accountId } : {})
                  }
                : undefined
            })()
        if (entry && isCurrent(entry)) {
          const list = cuts.get(record.provider)
          if (list) {
            list.push(entry)
          } else {
            cuts.set(record.provider, [entry])
          }
        }
      },
      /** What it did for each candidate: switched its cut, or skipped its busy provider. */
      apply: async (): Promise<SwitchPassResult> => {
        const applied = new Map<string, 'switched' | 'busy'>()
        await notes.flush(active)
        for (const [provider, adapter] of adapters) {
          const currentAfter = adapter.after()
          const candidates = (cuts.get(provider) ?? []).filter(
            (candidate) => candidate.cut.turnEndedAt > currentAfter && isCurrent(candidate)
          )
          if (!candidates.length || !active()) {
            skipped.delete(provider)
            continue
          }
          const now = context.now()
          const stamp = `${currentAfter}|${adapter.stateKey(now)}|${candidates
            .map(
              (c) =>
                `${automaticSwitchCutIdentity(c.id, c.cut)}${c.onward ? `:onward:${c.onward.accountId}` : ''}`
            )
            .join(',')}`
          const prior = skipped.get(provider)
          if (prior && prior.stamp === stamp && now < prior.until) {
            continue
          }
          const commitAtCut = <T>(trigger: AutomaticAccountSwitchCut, run: () => Promise<T>) =>
            context.serialize(trigger.id, async () => {
              const guard = adapter.holdsAcquire
                ? context.acquireAborts.begin(trigger.id)
                : undefined
              acquireCommit = guard ? { provider, signal: guard.signal } : undefined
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
            candidates.forEach((c) => applied.set(c.id, 'busy'))
            continue
          }
          let failed = false
          const result = await adapter
            .switch({
              provider,
              hostId: store.hostId,
              cuts: candidates,
              isCurrent,
              commitAtCut
            })
            .catch((error) => {
              failed = true
              warn(error)
              return undefined
            })
          const moved = result && !('reasons' in result) ? result : undefined
          const canNote = (cut: AutomaticAccountSwitchCut) =>
            cut.cut.turnEndedAt > adapter.after() && isCurrent(cut)
          const wroteReasons =
            result && 'reasons' in result && active()
              ? await notes.writeResult(result, adapter.label, canNote)
              : true
          if (moved) {
            ;(moved.handled ?? [moved]).forEach((c) => applied.set(c.id, 'switched'))
            skipped.delete(provider)
            if (active()) {
              await notes.writeResult(moved, adapter.label, canNote)
            }
          } else if (
            wroteReasons &&
            adapter.idle() &&
            (failed || adapter.after() === currentAfter)
          ) {
            skipped.set(provider, {
              stamp,
              until: now + (failed ? FAILURE_SKIP_MS : UNCHANGED_SKIP_MS)
            })
          }
        }
        return applied
      }
    }
  }
}

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'send' | 'deps' | 'conversation'>,
  delivery: Pick<
    StructuredAgentSessionClientDelivery,
    'publishStatus' | 'readUsageLimitCut' | 'reobserveTurnEnd' | 'replayTurnFailure'
  >
): StructuredAgentSessionUsageLimitContinue {
  const readLoadedSweepCut = (id: string) => delivery.readUsageLimitCut(id, true)
  const limit = new StructuredAgentSessionUsageLimitContinue({
    host: context.deps,
    sessions: context.sessions,
    readLoadedCut: readLoadedSweepCut,
    readSavedCut: (id) => readSavedUsageLimitSweepCut(context.deps.journalDatabase, id),
    readUsageLimitCandidates: (sessionIds) =>
      readUsageLimitCandidateSessions(context.deps.journalDatabase, sessionIds),
    readMigratedSavedCut: (id, options) =>
      readMigratedSavedUsageLimitCut(context.deps.journalDatabase, id, options),
    serialize: context.serialize,
    agentHasOpenWork: async (id, fence) => {
      if (context.sessions.get(id)?.child?.fence !== fence) {
        return false
      }
      const work = retainedStructuredAgentSessionWork(context, id)
      return structuredAgentSessionChildHasOpenWork(work, await work.currentWork())
    },
    send: (params) =>
      sendSettlingHold(limit.switchHolds, params, () =>
        host.send({ callerKey: 'trusted-local:usage-limit-continue' }, params)
      ),
    publish: delivery.publishStatus,
    beginAccountSwitch: beginAccountSwitch(context, host, readLoadedSweepCut),
    switchCandidate: (id, cut) => switchTakesCut(context.deps, id, cut),
    reobserve: delivery.reobserveTurnEnd,
    replayTurnFailure: (id, turn) =>
      host.conversation(id).then(() => delivery.replayTurnFailure(id, turn)),
    now: context.now
  })
  limit.start()
  return limit
}

/** A reopened chat re-reads its cut from the loaded journal. */
export function opened(
  limit: Pick<StructuredAgentSessionUsageLimitContinue, 'forget'> | undefined,
  queued: { onOpened: (id: string) => void },
  id: string
): void {
  limit?.forget(id)
  queued.onOpened(id)
}
