import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isUnnamedAgyLogin } from '../../../antigravity/login/agy-login-key'
import * as demandEval from '../../../../shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  agentSessionAccountHomesEqual,
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome,
  type AgentSessionLaunchedAccount,
  type AgentSessionLaunchedAccountRoute
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { UsageLimitAccountScope } from './structured-agent-session-usage-limit-account-types'
import { switchFreeIdentity, type SwitchReset } from './structured-agent-session-usage-limit-chain'
import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { claudeChatPin } from '../../../claude-accounts/profiles/routing/claude-account-pins'

export function sameAccountHome(
  left: AgentSessionAccountHome,
  right: AgentSessionAccountHome
): boolean {
  return isLegacyAgentSessionAccountHome(left) && isLegacyAgentSessionAccountHome(right)
    ? left.variable === right.variable &&
        normalizeRuntimePathForComparison(left.path) ===
          normalizeRuntimePathForComparison(right.path)
    : agentSessionAccountHomesEqual(left, right)
}

/** Two launch homes match when both are unset, or both are set to the same home. */
export function sameLaunchHome(
  left: AgentSessionAccountHome | undefined,
  right: AgentSessionAccountHome | undefined
): boolean {
  return (
    left === right || (left !== undefined && right !== undefined && sameAccountHome(left, right))
  )
}

/** The account a cut hit: prefers the root turn's immutable launch snapshot, falling back only to
 *  an exact-fence launch on the record. A later fence leaves the record's launch unknown (`relaunched`). */
export function usageLimitCutLaunch(
  record: Pick<AgentSessionRecord, 'provider' | 'launchedAccount'> | null | undefined,
  fence: number | undefined,
  turnLaunchAccount?: AgentSessionLaunchedAccount
): {
  home: AgentSessionAccountHome | null
  relaunched: boolean
  launchFence?: number
  /** The saved account (or special auth token) the cut's launch ran on. */
  accountId?: string
  /** Explicit route classification when proven; undefined on legacy records. */
  route?: AgentSessionLaunchedAccountRoute
} {
  const launched = record?.launchedAccount
  const own = turnLaunchAccount ?? (launched && launched.fence === fence ? launched : undefined)
  // Older root snapshots can classify agy's unnamed login as managed. Leave the stored row intact.
  const route = isUnnamedAgyLogin(record?.provider, own?.accountId) ? 'unknown' : own?.route
  const relaunched =
    launched !== undefined &&
    fence !== undefined &&
    launched.fence > fence &&
    (!own || route === 'unknown')
  return {
    home: relaunched ? null : own ? own.accountHome : null,
    relaunched,
    ...(relaunched ? { launchFence: launched.fence } : {}),
    ...(own?.accountId ? { accountId: own.accountId } : {}),
    ...(route ? { route } : {})
  }
}

/** What a chat's attribution was computed under: the sources' witness and the launch the record
 *  named. A send binds to both. */
export type UsageLimitAttributionBinding = {
  witness: string | undefined
  launchFence: number | undefined
  runtimeFence: number | undefined
  /** The bot account the chat was pinned to; a different pin reads a different account. */
  pin: string | null
}

export type UsageLimitAttributionHost = Pick<
  StructuredAgentSessionHostDeps,
  'usageLimitAutoContinue'
> & { store: Pick<AgentSessionRecordStore, 'getRecord'> }

export type UsageLimitAccountHost = UsageLimitAttributionHost &
  Pick<StructuredAgentSessionHostDeps, 'launchAccountHome'>

/** What a chat's usage-limit attribution is computed under, read from its record now. */
export function usageLimitAttributionBinding(
  id: string,
  host: UsageLimitAttributionHost
): UsageLimitAttributionBinding {
  const record = host.store.getRecord(id)
  return {
    witness: record ? host.usageLimitAutoContinue?.accountWitness?.(record.provider) : undefined,
    launchFence: record?.launchedAccount?.fence,
    runtimeFence: record?.lease?.runtimeFence,
    pin: claudeChatPin(record)
  }
}

export function usageLimitAttributionBindingHolds(
  id: string,
  host: UsageLimitAttributionHost,
  binding: UsageLimitAttributionBinding | undefined
): boolean {
  const record = host.store.getRecord(id)
  return (
    binding !== undefined &&
    record !== null &&
    host.usageLimitAutoContinue?.accountWitness?.(record.provider) === binding.witness &&
    record.lease?.runtimeFence === binding.runtimeFence &&
    record.launchedAccount?.fence === binding.launchFence &&
    claudeChatPin(record) === binding.pin
  )
}

type Relaunch = {
  cut: string
  to: AgentSessionAccountHome
  fence: number | undefined
  at: number
  cutEndedAt: number
  /** The newest reading seen since the relaunch; an older one arriving later never speaks. */
  seenAt?: number
  /** The first room of the current unbroken run of room readings, and the account it read. */
  room?: { at: number; account: string }
}

/** Cuts whose account is unknown after a relaunch. The account the chat starts on now may not be the
 *  one the cut hit, so room in its live reading, taken since this launch was first seen, releases
 *  the cut before its own reset. Derived each pass from readings; nothing is saved. */
export class UsageLimitRelaunchedCuts {
  private readonly relaunches = new Map<string, Relaunch>()

  beginPass(_now: number): void {}

  /** `to` is where the chat would start now, after the launch at `fence`; null when the cut's launch
   *  still names its account. */
  note(
    id: string,
    cut: string,
    to: AgentSessionAccountHome | null,
    fence: number | undefined,
    now: number,
    cutEndedAt = Number.NEGATIVE_INFINITY
  ): boolean {
    const current = this.relaunches.get(id)
    if (!to) {
      this.relaunches.delete(id)
      return false
    } else if (
      current?.cut !== cut ||
      current.fence !== fence ||
      !sameAccountHome(current.to, to)
    ) {
      // As with a move: only a reading taken after this launch was first seen speaks for it.
      this.relaunches.set(id, { cut, to, fence, at: now, cutEndedAt })
      return true
    }
    return false
  }

  at(id: string, cut: string): number | undefined {
    const relaunch = this.relaunches.get(id)
    return relaunch?.cut === cut ? relaunch.at : undefined
  }

  askForRoom({
    id,
    cut,
    provider,
    scope,
    now,
    demand
  }: {
    id: string
    cut: NativeChatUsageLimitCut & SwitchReset
    provider: string | undefined
    scope: UsageLimitAccountScope | undefined
    now: number
    demand?: demandEval.AccountQuotaDemand
  }): void {
    if (
      cut.resetFromSwitch !== true ||
      !provider ||
      !scope ||
      this.at(id, switchFreeIdentity(cut)) === undefined
    ) {
      return
    }
    const reading = scope.account?.read()
    if (reading) {
      this.roomAt(id, switchFreeIdentity(cut), scope.account?.key, reading, now, demand)
    }
  }

  /** When room released the cut, while the live reading of `account` still shows it: the first
   *  room of the current run, inside the overdue window. Anything else falls back to the cut's
   *  own reset: no usable reading, an older one, spending, or no windows to show room. */
  roomAt(
    id: string,
    cut: string,
    account: string | undefined,
    reading: ProviderRateLimits | null | undefined,
    now: number,
    demand?: demandEval.AccountQuotaDemand
  ): number | undefined {
    const relaunch = this.relaunches.get(id)
    if (
      relaunch?.cut !== cut ||
      account === undefined ||
      reading?.status !== 'ok' ||
      reading.usageMetadata?.source === 'live-session' ||
      reading.updatedAt < Math.max(relaunch.cutEndedAt, relaunch.seenAt ?? Number.NEGATIVE_INFINITY)
    ) {
      return undefined
    }
    relaunch.seenAt = reading.updatedAt
    if (!demandEval.demandReadingShowsRoom(reading, demand, now)) {
      relaunch.room = undefined
      return undefined
    }
    const d = demand
    account = d ? `${account}|${d.provider}:${d.scope}:${d.integration ?? ''}` : account
    if (
      relaunch.room?.account !== account ||
      reading.updatedAt - relaunch.room.at > NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
    ) {
      relaunch.room = { at: reading.updatedAt, account }
    }
    return now - relaunch.room.at <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
      ? relaunch.room.at
      : undefined
  }

  retain(shown: ReadonlySet<string>): void {
    for (const id of this.relaunches.keys()) {
      if (!shown.has(id)) {
        this.relaunches.delete(id)
      }
    }
  }

  forget(id: string): void {
    this.relaunches.delete(id)
  }

  clear(): void {
    this.relaunches.clear()
  }
}
