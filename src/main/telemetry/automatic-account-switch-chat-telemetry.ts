// Per-conversation chat attempt telemetry helpers (deduped via AutomaticSwitchLimitReachedDeduper).
// Never include account emails, ids, display names, paths, session/thread ids, prompt or error text.

import { effectiveCutCooldownResetAt } from '../../shared/agent-accounts/account-cooldown-codec'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { AutomaticAccountSwitchReason } from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { readAgyConversationBackend } from '../antigravity/agy-conversation-backend'
import { agyRecordResumeCursor } from '../antigravity/agy-quota-group'
import { automaticSwitchCutIdentity } from '../providers/accounts/automatic-account-switch'
import * as sw from '../providers/accounts/automatic-switch-adapter'
import * as chain from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import * as disp from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { usageLimitCutLaunch } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { switchVerdictCutKey } from '../native-chat/agent-session-wire/recovery/structured-agent-session-switch-eligibility'
import type { StructuredAgentSessionMutationContext } from '../native-chat/agent-session-wire/operations/structured-agent-session-mutation-context'
import * as lim from './automatic-account-switch-limit-telemetry'
import * as tel from './automatic-account-switch-telemetry'

const cutResetPassed = (
  cut: chain.HostUsageLimitCut & { turnEndedAt: number },
  onward: boolean,
  now: number
) => !onward && !cut.switchOnly && effectiveCutCooldownResetAt(cut, now) <= now

function isExternalLogin(record: AgentSessionRecord, cut: chain.HostUsageLimitCut): boolean {
  if (
    sw.isExternalLoginAccountId(usageLimitCutLaunch(record, cut.fence, cut.launchAccount).accountId)
  ) {
    return true
  }
  const backend =
    record.provider === 'antigravity'
      ? readAgyConversationBackend(agyRecordResumeCursor(record) ?? undefined)
      : undefined
  return Boolean(backend && backend.auth !== 'agy-login')
}

function unexplainedChatReason(
  cut: sw.AutomaticAccountSwitchCut,
  isCurrent: (cut: sw.AutomaticAccountSwitchCut) => boolean,
  adapter: sw.AutomaticSwitchAdapter,
  stopReason: AutomaticAccountSwitchReason | undefined
): AutomaticAccountSwitchReason {
  if (!isCurrent(cut) || cut.cut.turnEndedAt <= adapter.after()) {
    return 'person_or_newer_work'
  }
  if (sw.isExternalLoginSwitchCut(cut) || (cut.record && isExternalLogin(cut.record, cut.cut))) {
    return 'external_login'
  }
  if (cut.record?.provider === 'antigravity' && !cut.onward) {
    if (!sw.agyCutAccount(cut)) {
      return 'source_unknown'
    }
    const cursor = agyRecordResumeCursor(cut.record)
    if (cursor && !readAgyConversationBackend(cursor)) {
      return 'could-not-check'
    }
  }
  if (stopReason !== undefined) {
    return stopReason
  }
  return cut.sourceProof?.kind === 'unknown'
    ? 'source_unknown'
    : chain.isEligibleSwitchChain(cut.cut.chain)
      ? 'person_or_newer_work'
      : 'not_eligible'
}

export function createChatSwitchTelemetryPass(
  deduper: lim.AutomaticSwitchLimitReachedDeduper | undefined,
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'store' | 'usageLimitAutoContinue'>,
  cancelling: (id: string, cut: chain.HostUsageLimitCut) => boolean,
  active: () => boolean,
  now: () => number
) {
  const { store, usageLimitAutoContinue: auto } = deps
  const runtime =
    store.hostId === LOCAL_EXECUTION_HOST_ID ? ('local' as const) : ('remote' as const)
  const seen: { id: string; cut: chain.HostUsageLimitCut & { turnEndedAt: number } }[] = []
  const noteSeen = (id: string, cut: chain.HostUsageLimitCut) => {
    if (!cut.signedOut && !cut.switchOnly && cut.turnEndedAt !== undefined) {
      seen.push({ id, cut: { ...cut, turnEndedAt: cut.turnEndedAt } })
    }
  }
  const emitUnseen = (
    deferred: ReadonlySet<string>,
    after: ReadonlyMap<sw.AutomaticSwitchProvider, number>
  ) => {
    if (!deduper || !active()) {
      return
    }
    const at = now()
    for (const { id, cut } of seen) {
      const key = `chat:${id}:${cut.turnItemId}`
      if (
        deferred.has(switchVerdictCutKey(id, cut)) ||
        cutResetPassed(cut, false, at) ||
        !deduper.isUnseen(key)
      ) {
        continue
      }
      const r = store.getRecord(id)
      const provider = r ? tel.toAutomaticSwitchTelemetryProvider(r.provider) : null
      if (!r || !provider) {
        continue
      }
      const floor = after.get(r.provider)
      const personal =
        !disp.isUsageLimitChatOpen(store, id) ||
        disp.cancelsCut(r.usageLimitContinueCancel, cut) ||
        cancelling(id, cut) ||
        auto?.isSupersededRun?.(id, cut.turnEndedAt) === true ||
        auto?.isWorkspaceAsleep(
          r.location.workspaceId,
          r.location.executionHostId,
          r.sleptAt === undefined
        ) === true ||
        (floor !== undefined && Number.isFinite(floor) && cut.turnEndedAt <= floor) ||
        usageLimitCutLaunch(r, cut.fence, cut.launchAccount).relaunched
      const reason: AutomaticAccountSwitchReason = isExternalLogin(r, cut)
        ? 'external_login'
        : personal
          ? 'person_or_newer_work'
          : 'not_eligible'
      deduper.recordAttempt(
        key,
        lim.nonMoveAttemptProps(provider, 'chat', reason, false, 0, runtime)
      )
    }
  }
  return {
    noteSeen,
    emitUnseen,
    fallback: (hasPending: () => boolean, releasePending: () => Promise<void>) =>
      (active() && deduper !== undefined) || hasPending()
        ? {
            collect: active() && deduper !== undefined ? noteSeen : () => {},
            apply: async () => {
              emitUnseen(new Set(), new Map())
              if (hasPending()) {
                await releasePending()
              }
              return false
            }
          }
        : undefined,
    trackBatch: (b: {
      provider: string
      adapter: sw.AutomaticSwitchAdapter
      decided: readonly sw.AutomaticAccountSwitchCut[]
      deferredKeys: ReadonlySet<string>
      movedByRecord: ReadonlySet<string>
      result?: sw.AutomaticAccountSwitchResult
      stopReason?: AutomaticAccountSwitchReason
      failed?: boolean
      isCurrent: (cut: sw.AutomaticAccountSwitchCut) => boolean
      now: number
    }) => {
      const provider = tel.toAutomaticSwitchTelemetryProvider(b.provider)
      if (!provider || !deduper) {
        return
      }
      const moved = b.result && !('reasons' in b.result) ? b.result : undefined
      const handled = new Set(
        (moved ? (moved.handled?.length ? moved.handled : [moved]) : []).map((c) =>
          switchVerdictCutKey(c.id, c.cut)
        )
      )
      const skips = new Map<string, sw.AutomaticAccountSwitchSkip>()
      for (const s of moved
        ? (moved.skippedReasons ?? [])
        : b.result && 'reasons' in b.result
          ? b.result.reasons
          : []) {
        const k = switchVerdictCutKey(s.cut.id, s.cut.cut)
        if (!skips.has(k)) {
          skips.set(k, s)
        }
      }
      for (const c of b.decided) {
        const key = switchVerdictCutKey(c.id, c.cut)
        if (b.deferredKeys.has(key)) {
          continue
        }
        const limitKey = `chat:${c.id}:${c.cut.turnItemId}`
        if (b.movedByRecord.has(key)) {
          const hop = handled.has(key)
            ? moved?.handledHops
              ? moved.handledHops.get(automaticSwitchCutIdentity(c.id, c.cut))
              : moved?.hop
            : c.onward
              ? 1
              : 0
          deduper.recordAttempt(limitKey, {
            provider,
            surface: 'chat',
            outcome: 'moved',
            onward: Boolean(c.onward || (hop !== undefined && hop > 0)),
            hop: tel.clampAutomaticSwitchHop(hop),
            runtime
          })
          continue
        }
        if (cutResetPassed(c.cut, Boolean(c.onward), b.now)) {
          continue
        }
        const skip = b.failed ? undefined : skips.get(key)
        if (skip?.reason === 'stays-on-profile') {
          continue
        }
        const reason = b.failed
          ? 'switch_failed'
          : skip
            ? (lim.readSkipTelemetryReason(skip) ?? skip.reason)
            : unexplainedChatReason(c, b.isCurrent, b.adapter, b.stopReason)
        deduper.recordAttempt(
          limitKey,
          lim.nonMoveAttemptProps(
            provider,
            'chat',
            reason,
            Boolean(c.onward || (skip?.hop !== undefined && skip.hop > 0)),
            tel.clampAutomaticSwitchHop(skip?.hop),
            runtime,
            skip?.reason,
            b.failed ? 'threw' : undefined
          )
        )
      }
    }
  }
}
