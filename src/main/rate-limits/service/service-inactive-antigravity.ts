import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type {
  AntigravityAccountUsage,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import {
  fetchInactiveAntigravityAccountUsage,
  isEligibleInactiveAntigravityCredential
} from '../providers/antigravity/antigravity-inactive-account-usage'
import { antigravityCommandName } from '../providers/antigravity/antigravity-usage-command'
import { isAntigravityUsageRuntimeUnsupported } from '../providers/antigravity/antigravity-usage-fetcher'
import { prepareHostAntigravityRunner } from '../providers/antigravity/antigravity-usage-host-program'
import { MIN_REFETCH_MS } from './service-types'

export type InactiveAntigravityQueueState = {
  inFlight: Promise<void> | null
  forceQueued: boolean
  signInHolds: Map<string, string>
  lastReadAt: Map<string, number>
}

export type InactiveAntigravityQueueHost = {
  state: InactiveAntigravityQueueState
  target: () => RateLimitRuntimeTarget
  recorder: () => AntigravityAccountUsageRecorder | null
  beginCycle: () => { controller: AbortController; signal: AbortSignal }
  finishCycle: (controller: AbortController) => void
  isEnabled: () => boolean
  isStopped: () => boolean
  isActiveLaneFetching: () => boolean
  waitForActiveLaneIdle: () => Promise<void>
  networkProxySettings: () => NetworkProxySettings | undefined
  publishAccounts: (accounts: AntigravityAccountUsage[], targetKey: string) => void
}

/** Joins an in-flight inactive Antigravity fetch or starts one; explicit refresh queues one forced pass. */
export function startInactiveAntigravityFetch(
  host: InactiveAntigravityQueueHost,
  force: boolean
): Promise<void> {
  const recorder = host.recorder()
  if (
    process.platform === 'win32' ||
    host.target().runtime !== 'host' ||
    !host.isEnabled() ||
    !recorder?.readInactiveCandidates ||
    !recorder?.recordInactiveReading
  ) {
    return Promise.resolve()
  }
  if (host.state.inFlight) {
    if (force) {
      host.state.forceQueued = true
    }
    return host.state.inFlight
  }
  const run = (async () => {
    for (let runForce = force; !host.isStopped(); runForce = true) {
      const currentRecorder = host.recorder()
      if (!currentRecorder) {
        break
      }
      await runInactiveAntigravityPass({
        target: host.target(),
        recorder: currentRecorder,
        force: runForce,
        signInHolds: host.state.signInHolds,
        lastReadAt: host.state.lastReadAt,
        beginCycle: host.beginCycle,
        finishCycle: host.finishCycle,
        isEnabled: host.isEnabled,
        isStopped: host.isStopped,
        isActiveLaneFetching: host.isActiveLaneFetching,
        waitForActiveLaneIdle: host.waitForActiveLaneIdle,
        currentTargetKey: () => localAccountRuntimeTargetKey(host.target()),
        networkProxySettings: host.networkProxySettings,
        publishAccounts: host.publishAccounts
      })
      if (!host.state.forceQueued) {
        break
      }
      host.state.forceQueued = false
    }
  })().finally(() => {
    host.state.forceQueued = false
    if (host.state.inFlight === run) {
      host.state.inFlight = null
    }
  })
  host.state.inFlight = run
  return run
}

export type InactiveAntigravityPassContext = {
  target: RateLimitRuntimeTarget
  recorder: AntigravityAccountUsageRecorder
  force: boolean
  signInHolds: Map<string, string>
  lastReadAt: Map<string, number>
  beginCycle: () => { controller: AbortController; signal: AbortSignal }
  finishCycle: (controller: AbortController) => void
  isEnabled: () => boolean
  isStopped: () => boolean
  isActiveLaneFetching: () => boolean
  waitForActiveLaneIdle: () => Promise<void>
  currentTargetKey: () => string
  networkProxySettings: () => NetworkProxySettings | undefined
  publishAccounts: (accounts: AntigravityAccountUsage[], targetKey: string) => void
}

export async function runInactiveAntigravityPass(
  ctx: InactiveAntigravityPassContext
): Promise<void> {
  if (
    ctx.target.runtime !== 'host' ||
    !ctx.isEnabled() ||
    !ctx.recorder.readInactiveCandidates ||
    !ctx.recorder.recordInactiveReading
  ) {
    return
  }
  const targetKey = localAccountRuntimeTargetKey(ctx.target)
  if (isAntigravityUsageRuntimeUnsupported(targetKey)) {
    return
  }
  const { controller, signal } = ctx.beginCycle()
  const isCancelled = (): boolean =>
    signal.aborted || ctx.isStopped() || !ctx.isEnabled() || ctx.currentTargetKey() !== targetKey

  try {
    while (ctx.isActiveLaneFetching() && !isCancelled()) {
      await ctx.waitForActiveLaneIdle()
    }
    if (isCancelled()) {
      return
    }
    const snapshot = await ctx.recorder.readInactiveCandidates(ctx.target, signal)
    if (isCancelled() || snapshot.accounts.length === 0) {
      return
    }
    const currentIds = new Set(snapshot.accounts.map((account) => account.id))
    for (const id of ctx.signInHolds.keys()) {
      if (!currentIds.has(id)) {
        ctx.signInHolds.delete(id)
      }
    }
    for (const id of ctx.lastReadAt.keys()) {
      if (!currentIds.has(id)) {
        ctx.lastReadAt.delete(id)
      }
    }

    const now = Date.now()
    const skipActiveId =
      snapshot.activeAccountId ?? (snapshot.hasActiveLogin ? snapshot.selectedAccountId : null)
    const eligible = snapshot.accounts.filter((account) => {
      if (account.id === skipActiveId || AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        return false
      }
      if (!isEligibleInactiveAntigravityCredential(account.credentials)) {
        return false
      }
      if (ctx.force) {
        ctx.signInHolds.delete(account.id)
        return true
      }
      const heldCredentials = ctx.signInHolds.get(account.id)
      if (heldCredentials === account.credentials) {
        return false
      }
      if (heldCredentials !== undefined) {
        ctx.signInHolds.delete(account.id)
      }
      const lastReadAt = Math.max(
        account.storedReadingUpdatedAt ?? Number.NEGATIVE_INFINITY,
        ctx.lastReadAt.get(account.id) ?? Number.NEGATIVE_INFINITY
      )
      const elapsed = now - lastReadAt
      return elapsed < 0 || elapsed >= MIN_REFETCH_MS
    })
    if (eligible.length === 0) {
      return
    }

    const runner = await prepareHostAntigravityRunner(antigravityCommandName(), {
      networkProxySettings: ctx.networkProxySettings(),
      signal
    })
    if (!runner || isCancelled()) {
      return
    }
    const version = await runner.verifyVersion()
    if (!version.supported || isCancelled()) {
      return
    }

    for (const account of eligible) {
      if (isCancelled()) {
        break
      }
      while (ctx.isActiveLaneFetching() && !isCancelled()) {
        await ctx.waitForActiveLaneIdle()
      }
      if (isCancelled()) {
        break
      }
      if (AGY_HOST_SELECTION.hasTrackedProcess(account.id)) {
        continue
      }
      try {
        const outcome = await fetchInactiveAntigravityAccountUsage(account, runner, { signal })
        if (outcome.kind === 'unsupported-runtime' || isCancelled()) {
          break
        }
        if (outcome.kind === 'skipped') {
          continue
        }
        ctx.lastReadAt.set(account.id, Date.now())
        if (outcome.kind === 'sign-in-hold') {
          ctx.signInHolds.set(account.id, account.credentials)
        } else if (outcome.kind === 'ok') {
          ctx.signInHolds.delete(account.id)
        }
        if (outcome.kind === 'ok' || outcome.refreshedCredentials) {
          const updated = await ctx.recorder.recordInactiveReading(
            ctx.target,
            {
              accountId: account.id,
              originalCredentials: account.credentials,
              refreshedCredentials: outcome.refreshedCredentials,
              limits: outcome.kind === 'ok' ? outcome.limits : null
            },
            signal
          )
          if (updated && !isCancelled()) {
            ctx.publishAccounts(updated, targetKey)
          }
        }
      } catch {
        // Isolate each account's failure so sibling accounts continue.
      }
    }
  } finally {
    ctx.finishCycle(controller)
  }
}
