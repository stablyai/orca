import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { TERMINAL_WORKTREE_HOT_RETAIN_LIMIT } from '@/store/terminals/parking/terminal-hidden-view-parking'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { AppState } from '../../../store/types'
import {
  runtimeHostStatusEntry,
  subscribeAppStoreWithStatuses,
  type RuntimeStatuses
} from '../../../store/slices/runtime-status/views/runtime-status-owner'
import {
  getRuntimeEnvironmentRevision,
  listedRuntimeEnvironmentRevision
} from '../../rpc/environment-revisions/runtime-environment-revision'
import { subscribeSharedBotHosts } from '../../hosts/shared-bot-hosts/shared-bot-host-catalog'
import type {
  ActiveSessionTabsSubscription,
  ActiveSubscriptionArgs,
  installActiveSessionTabsSubscription
} from './active-session-subscription'

// Match selected plus hot-retained mounted worktrees; a smaller pool resubscribes on every switch among panes that never park.
const WARM_WORKTREE_SESSION_SUBSCRIPTION_LIMIT = 1 + TERMINAL_WORKTREE_HOT_RETAIN_LIMIT

type StreamIdentity = {
  connectionGeneration: number
  runtimeId: string | null
  pairingRevision: number | undefined
}

type WarmEntry = {
  environmentId: string
  identity: StreamIdentity
  pairingRevision: number | undefined
  subscription: ActiveSessionTabsSubscription
}

function streamIdentity(
  connectionGeneration: number,
  runtimeId: string | null,
  pairingRevision: number | undefined
): StreamIdentity {
  return { connectionGeneration, runtimeId, pairingRevision }
}

/** First probe learning runtimeId on the same connection adopts it; a different runtimeId restarts. */
function sameOrAdoptedSession(entry: WarmEntry, next: StreamIdentity): boolean {
  if (
    entry.identity.connectionGeneration !== next.connectionGeneration ||
    entry.identity.pairingRevision !== next.pairingRevision
  ) {
    return false
  }
  if (entry.identity.runtimeId === null && next.runtimeId !== null) {
    entry.identity = next
    return true
  }
  return entry.identity.runtimeId === next.runtimeId
}

/** The same identity use-web-session-tabs-sync.ts derives for the selected host. */
function currentStreamIdentity(
  state: AppState,
  statuses: RuntimeStatuses,
  environmentId: string
): StreamIdentity {
  const status = runtimeHostStatusEntry(statuses, environmentId)
  const environment = state.runtimeEnvironments.find(({ id }) => id === environmentId)
  return streamIdentity(
    status?.connectionGeneration ?? 0,
    lastVerifiedRuntimeStatus(status)?.runtimeId ?? null,
    listedRuntimeEnvironmentRevision(environment, environmentId)
  )
}

export type WarmWorktreeSessionSubscriptions = {
  /** Make this worktree's stream current, reusing a warm one installed for the same connection. */
  select: (args: ActiveSubscriptionArgs, runtimeId: string | null) => void
  /** The host answered again: restart only streams that ended, never a live one. */
  restartEnded: (environmentId: string) => void
  dispose: () => void
}

/** Keep session.tabs streams warm across switches; reinstalling costs SSH round-trips and snapshot reapplication each time. */
export function createWarmWorktreeSessionSubscriptions(
  install: typeof installActiveSessionTabsSubscription
): WarmWorktreeSessionSubscriptions {
  // Map order is recency: the last entry is the selected worktree's stream.
  const entries = new Map<string, WarmEntry>()
  let selectedKey: string | null = null

  const drop = (key: string): void => {
    const entry = entries.get(key)
    entries.delete(key)
    entry?.subscription()
  }
  const dropUnselected = (): void => {
    for (const key of entries.keys()) {
      if (key !== selectedKey) {
        drop(key)
      }
    }
  }
  // Hidden windows park/resume all streams together; warm streams would multiply reveal round-trips.
  const unsubscribeVisibility = subscribeWindowParkVisibility(() => {
    if (!getWindowParkVisible()) {
      dropUnselected()
    }
  })

  // Unselected hosts do not rerun selection effects; invalidate warm streams on re-pair/removal/restart or they retry dead identities.
  const unsubscribeStore = subscribeAppStoreWithStatuses(
    (state, previous, statuses, previousStatuses) => {
      if (
        state.runtimeEnvironments === previous.runtimeEnvironments &&
        statuses === previousStatuses
      ) {
        return
      }
      for (const [key, entry] of entries) {
        if (
          !sameOrAdoptedSession(entry, currentStreamIdentity(state, statuses, entry.environmentId))
        ) {
          drop(key)
        }
      }
    }
  )

  // A share taken away or dismissed changes neither list above. This hears it before the streams held for
  // its host, which would take the missing row for a host they may follow.
  const unsubscribeSharedHosts = subscribeSharedBotHosts(() => {
    for (const [key, entry] of entries) {
      if (getRuntimeEnvironmentRevision(entry.environmentId) !== entry.pairingRevision) {
        drop(key)
      }
    }
  })

  return {
    select: (args, runtimeId) => {
      if (!args.workspaceSessionReady) {
        selectedKey = null
        dropUnselected()
        return
      }
      const environmentId = args.activeWorktreeRuntimeEnvironmentId?.trim()
      const identity = streamIdentity(
        args.activeWorktreeRuntimeConnectionGeneration,
        runtimeId,
        args.activeWorktreeRuntimePairingRevision
      )
      for (const [key, entry] of entries) {
        // A new runtime session or re-pair invalidates every stream cut from the old one.
        if (
          (entry.environmentId === environmentId && !sameOrAdoptedSession(entry, identity)) ||
          getRuntimeEnvironmentRevision(entry.environmentId) !== entry.pairingRevision
        ) {
          drop(key)
        }
      }
      const key =
        environmentId && args.activeWorktreeId
          ? `${environmentId}\u0000${args.activeWorktreeId}`
          : null
      selectedKey = key
      if (!key || !environmentId) {
        return
      }
      const warm = entries.get(key)
      if (warm) {
        entries.delete(key)
        entries.set(key, warm)
        warm.subscription.reconsiderSelected()
      } else {
        const subscription = install(args)
        if (!subscription) {
          return
        }
        entries.set(key, {
          environmentId,
          identity,
          pairingRevision: args.activeWorktreeRuntimePairingRevision,
          subscription
        })
      }
      for (const oldest of entries.keys()) {
        if (entries.size <= WARM_WORKTREE_SESSION_SUBSCRIPTION_LIMIT) {
          break
        }
        drop(oldest)
      }
    },
    restartEnded: (environmentId) => {
      for (const entry of entries.values()) {
        if (entry.environmentId === environmentId) {
          entry.subscription.restartEnded()
        }
      }
    },
    dispose: () => {
      unsubscribeStore()
      unsubscribeSharedHosts()
      unsubscribeVisibility()
      selectedKey = null
      for (const key of entries.keys()) {
        drop(key)
      }
    }
  }
}
