import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RecoveryTranscriptReader } from './account-recovery-history'
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from './automatic-switch-adapter'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import type { AccountSwitchSettings, ManagedAccountLane } from './automatic-switch-reason'
import {
  latestAccountReading,
  usageRejectsLogin,
  type NextHostAccountResolution
} from './next-account-resolution'
import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'

type Account = ClaudeManagedAccount | CodexManagedAccount

export type OnwardReturnRequest = {
  /** Today's stop result, already recorded; returned whenever the host does not move. */
  stop: AutomaticAccountSwitchResult
  trigger: AutomaticAccountSwitchCut
  next: Extract<NextHostAccountResolution, { reason: unknown }>
  /** Settings this run read after marking the stopped host signed out. */
  settings: AccountSwitchSettings
  stoppedId: string
  visited: ReadonlySet<string>
  handled: readonly AutomaticAccountSwitchCut[]
  movedFrom: string
  hop: number | undefined
  launchEnv: NodeJS.ProcessEnv
  deadlineAt: number
  isCurrent: () => boolean
  commitAtCut: <T>(cut: AutomaticAccountSwitchCut, run: () => Promise<T>) => Promise<T | undefined>
}

export type ManagedSwitchDeps = {
  lane: ManagedAccountLane
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  hasRecoveredAfter?: (key: string, since: number) => boolean
  markSignedOut?: (accountId: string, signedOutAt: number) => Promise<void> | void
  launchEnv: () => NodeJS.ProcessEnv
  launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
  hostLaunchHome?: () => Promise<AgentSessionAccountHome | null>
  transcript: RecoveryTranscriptReader
  canPrepare: () => boolean
  select: (
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  now: () => number
}
type OnwardReturnDeps = Pick<
  ManagedSwitchDeps,
  'lane' | 'settings' | 'rateLimits' | 'select' | 'now'
>

const superseded = new Error('Onward return superseded')
const unsettled = new Error('Onward return still publishing')
const signedOut = (a: Account | undefined) =>
  a?.signedOutAt !== undefined && a.lastAuthenticatedAt <= a.signedOutAt

/** The saved account the limited turn launched on, only when this run's resolver passed it over
 *  for usage alone: any other skip already judged its login, which must not be read again. */
function spentOrigin(req: OnwardReturnRequest): string | undefined {
  const root = req.trigger.cut.signedOut?.rootLaunchAccount
  const id = root?.route === 'managed' ? root.accountId : undefined
  return id &&
    id !== req.stoppedId &&
    !req.visited.has(id) &&
    req.next.skipped?.some((s) => s.id === id && s.reason === 'coolingDown')
    ? id
    : undefined
}

/** After an onward stop marks the host's account signed out, moves the host back to the walk's
 *  signed-in origin so new chats stop failing sign-in; the chat waits there for its reset. One
 *  local login read, no usage fetch, and the stop stands on any doubt. */
export async function returnHostAfterOnwardStop(
  req: OnwardReturnRequest,
  deps: OnwardReturnDeps
): Promise<AutomaticAccountSwitchResult | undefined> {
  const { provider } = deps.lane
  const originId = spentOrigin(req)
  const account = originId
    ? deps.lane.accounts(req.settings)?.find((a) => a.id === originId)
    : undefined
  if (!account || switchDestinationBlock(account, readPausedAccountIds(req.settings, provider))) {
    return req.stop
  }
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const rejected = (a: Account, covered: boolean) =>
    signedOut(a) ||
    usageRejectsLogin(
      latestAccountReading(
        deps.rateLimits?.cachedAccountUsage(provider, true),
        covered ? null : a.id
      ),
      a
    )
  try {
    const login =
      'managedHomePath' in account
        ? { covered: false, checkLogin: () => hasCodexSubscription(account, deps.now()) }
        : router &&
          (await boundedSwitchAwait(
            claudeRecoveryLogin(router, req.launchEnv)(account),
            req.deadlineAt,
            deps.now
          ))
    if (!login?.checkLogin || rejected(account, login.covered)) {
      return req.stop
    }
    const ok = await boundedSwitchAwait(login.checkLogin(), req.deadlineAt, deps.now)
    if (ok !== true) {
      return req.stop
    }
    const after = automaticAccountSwitchAfter(req.settings, provider)
    let committed = false
    const beforeCommit = (stillIdle: () => boolean) => {
      const latest = deps.settings()
      const roster = deps.lane.accounts(latest) ?? []
      const origin = roster.find((a) => a.id === account.id)
      if (
        !stillIdle() ||
        deps.now() >= req.deadlineAt ||
        !req.isCurrent() ||
        deps.lane.hostId(latest) !== req.stoppedId ||
        automaticAccountSwitchAfter(latest, provider) !== after ||
        !signedOut(roster.find((a) => a.id === req.stoppedId)) ||
        !origin ||
        switchDestinationBlock(origin, readPausedAccountIds(latest, provider)) ||
        rejected(origin, login.covered)
      ) {
        throw superseded
      }
      committed = true
    }
    const moved = await req.commitAtCut(req.trigger, async () => {
      const selectP = deps.select(account.id, beforeCommit)
      const sel = await (selectP
        ? boundedSwitchAwait(selectP, req.deadlineAt, deps.now).catch(async (error: unknown) => {
            // beforeCommit refuses past the deadline, so only a select it already let through can
            // still land; wait for its real outcome rather than trusting the saved pointer.
            if (error !== SWITCH_BOUNDED_TIMEOUT || !committed) {
              throw error
            }
            const late = await withTimeoutResult(
              selectP.then(
                (value) => ({ value }),
                () => ({ value: undefined })
              ),
              SWITCH_LOCAL_OP_TIMEOUT_MS
            )
            if (!late.ok) {
              throw unsettled
            }
            return late.value.value
          })
        : undefined)
      return sel?.activeAccountId === account.id
    })
    if (!moved) {
      return req.stop
    }
    const names = req.settings.managedAccountDisplayNames
    return {
      ...req.trigger,
      movedFrom: req.movedFrom,
      movedTo: getManagedAccountDisplayName(names, provider, account.id) ?? account.email,
      ...(req.hop !== undefined ? { hop: req.hop } : {}),
      handled: req.handled
    }
  } catch (error) {
    if (error === unsettled) {
      // Neither note would be true yet, and the stop marker already keeps this cut from retrying.
      return undefined
    }
    if (error !== superseded && error !== SWITCH_BOUNDED_TIMEOUT) {
      console.warn('[accounts] Could not return the host to its earlier account:', error)
    }
    return req.stop
  }
}
