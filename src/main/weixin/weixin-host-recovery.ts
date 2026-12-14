// Retry for one Weixin account: restart the loop, but never around Weixin's own pause.
import type { WeixinAccountCredential } from './weixin-credential-store'
import type { WeixinStateStore } from './weixin-state-store'

export type WeixinRetryOutcome = 'restarted' | 'session_paused' | 'not_connected'

export type WeixinRetryDeps = {
  credential: WeixinAccountCredential | null
  isLive: () => boolean
  stateStore: WeixinStateStore
  stopPoller: (ilinkBotId: string) => Promise<void>
  startPoller: (credential: WeixinAccountCredential) => void
  onProblemCleared?: (ilinkBotId: string) => void
  now: () => number
}

export async function retryWeixinAccount(
  deps: WeixinRetryDeps,
  ilinkBotId: string
): Promise<WeixinRetryOutcome> {
  if (!deps.credential || !deps.isLive()) {
    return 'not_connected'
  }
  const pausedUntil = deps.stateStore.getSessionPausedUntil(ilinkBotId)
  if (pausedUntil && pausedUntil > deps.now()) {
    return 'session_paused'
  }
  deps.onProblemCleared?.(ilinkBotId)
  // The old loop may be inside its long poll or a backoff wait; ending it first keeps one poller.
  await deps.stopPoller(ilinkBotId)
  deps.startPoller(deps.credential)
  return 'restarted'
}
