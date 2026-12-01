import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

const ACK_COALESCE_DELAY_MS = 45
const ACK_COALESCE_FRAMES = 2

/** Coalesces cumulative browser.screencast.ack requests (first frame immediately, then every 2 frames or 45ms). */
export function createBrowserScreencastAckScheduler(args: {
  client: RpcClient
  worktree: string
  isCurrent: () => boolean
}) {
  let subscriptionId: string | null = null
  let pendingSeq: number | null = null
  let unackedFrames = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let firstFrameAcked = false

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flush = (): void => {
    clearTimer()
    if (!subscriptionId || pendingSeq === null || !args.isCurrent()) {
      return
    }
    const seq = pendingSeq
    pendingSeq = null
    unackedFrames = 0
    void args.client
      .sendRequest('browser.screencast.ack', {
        worktree: args.worktree,
        subscriptionId,
        seq
      })
      .catch(() => {})
  }

  return {
    setSubscriptionId(nextId: string | null): void {
      if (nextId !== subscriptionId) {
        clearTimer()
        pendingSeq = null
        unackedFrames = 0
        firstFrameAcked = false
      }
      subscriptionId = nextId
    },
    ack(seq: number): void {
      if (!subscriptionId) {
        return
      }
      pendingSeq = seq
      unackedFrames += 1
      if (!firstFrameAcked || unackedFrames >= ACK_COALESCE_FRAMES) {
        firstFrameAcked = true
        flush()
        return
      }
      if (timer === null) {
        timer = setTimeout(flush, ACK_COALESCE_DELAY_MS)
      }
    },
    dispose(): void {
      clearTimer()
      subscriptionId = null
      pendingSeq = null
    }
  }
}
