import type { SharedClientEventsClient } from '../../transport/connection/shared-client-events'
import { subscribeRuntimeClientEvents } from '../../transport/runtime-client-event-subscription'
import {
  HOST_REFRESH_FALLBACK_MS,
  type HostAppState
} from '../../worktree/execution-hosts/host-worktree-refresh'
import {
  botChangeConcerns,
  readBotChangeScope,
  readBotChangeScopeWithItems,
  type BotChangeInterest,
  type BotChangeScope
} from '../../../../src/shared/bots/core/bot-change-scope'

export type HostBotRefreshReason = 'unlisted'

/** Re-reads a bot view the way the host list re-reads workspaces: on the host's botsChanged, after a
 *  reconnect and on the foreground, never in the background. A stream not up yet, or a read that
 *  failed, falls back to the host list's poll. */
export function startHostBotRefresh({
  client,
  appState,
  refresh: read,
  listed,
  interest,
  eventsFromThisHost = true
}: {
  client: SharedClientEventsClient
  appState: HostAppState
  /** Gets the notice's scope; none for a reconnect, the foreground or an older host's notice.
   *  `reason` is `'unlisted'` when a fallback tick runs on a ready direct stream only because
   *  `listed()` is false. Return the read to keep fallback polls from piling up behind it. */
  refresh: (changed?: BotChangeScope, reason?: HostBotRefreshReason) => void | Promise<unknown>
  /** Read per tick: whether the last read listed the host's bots. */
  listed: () => boolean
  /** Read per notice: the bot and kinds of change the view shows; without it, every notice reads. A
   *  notice from an older host names none, and reads. */
  interest?: () => BotChangeInterest
  /** False for relayed servers whose botsChanged events the paired desktop stream does not carry. */
  eventsFromThisHost?: boolean
}): () => void {
  let streamReady = false
  let stopped = false
  let pending: { retry: boolean } | undefined
  let missedPoll = false
  const refresh = (changed?: BotChangeScope, reason?: HostBotRefreshReason): void => {
    missedPoll = false
    const request = read(changed, reason)
    if (!request) {
      return
    }
    const current = { retry: reason === 'unlisted' }
    pending = current
    const settled = () => {
      if (pending !== current) {
        return
      }
      pending = undefined
      if (missedPoll && !stopped) {
        refreshInForeground()
      }
    }
    void request.then(settled, settled)
  }
  const refreshInForeground = (changed?: BotChangeScope, reason?: HostBotRefreshReason): void => {
    if (appState.currentState === 'active') {
      refresh(changed, reason)
    }
  }
  const appStateSubscription = appState.addEventListener('change', (state) => {
    if (state === 'active') {
      refresh()
    }
  })
  const interval = setInterval(() => {
    if (!streamReady || !eventsFromThisHost) {
      if (pending) {
        missedPoll ||= appState.currentState === 'active'
      } else {
        refreshInForeground()
      }
    } else if (!pending?.retry && !listed()) {
      // Keep the first retry: a slow initial refusal can end polling.
      refreshInForeground(undefined, 'unlisted')
    }
  }, HOST_REFRESH_FALLBACK_MS)
  const unsubscribe = subscribeRuntimeClientEvents(client, {
    onReady: (replayed) => {
      streamReady = true
      // A skipped poll may be the only read covering changes before the stream came up.
      if (replayed || missedPoll) {
        refreshInForeground()
      }
    },
    onLost: () => {
      streamReady = false
    },
    onEvent: (event) => {
      if (
        !eventsFromThisHost ||
        event.type !== 'botsChanged' ||
        appState.currentState !== 'active'
      ) {
        return
      }
      const changed = readBotChangeScope(event)
      if (!interest || botChangeConcerns(changed, interest())) {
        refresh(readBotChangeScopeWithItems(event))
      }
    }
  })
  refresh()
  return () => {
    if (stopped) {
      return
    }
    stopped = true
    clearInterval(interval)
    appStateSubscription.remove()
    unsubscribe()
  }
}
