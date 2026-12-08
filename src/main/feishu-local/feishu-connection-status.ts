import type { FeishuLocalStatus } from '../../shared/bots/feishu-local'
import type { Binding } from './feishu-binding'

const HOLD_AWAITING_PAIR: ReadonlySet<FeishuLocalStatus> = new Set([
  'connecting',
  'listening',
  'permission',
  'subscription',
  'retrying'
])

const LISTENER_STATUS: ReadonlySet<FeishuLocalStatus> = new Set([
  'permission',
  'subscription',
  'retrying'
])

export type FeishuConnectionStatus = {
  status: FeishuLocalStatus
  listenerStatus?: FeishuLocalStatus
}

/**
 * Keeps `awaiting-pair` visible while an unpaired listener starts, fails or retries:
 * otherwise its buttons disappear until the listener becomes ready.
 */
export function feishuConnectionStatus(input: {
  binding: Pick<Binding, 'owner' | 'awaitingPair'>
  phase: FeishuLocalStatus
  needsReview: boolean
  botActive: boolean
  deliveryRetry: 'retrying' | 'upload-permission' | null
}): FeishuConnectionStatus {
  const { binding, phase, needsReview, botActive, deliveryRetry } = input
  if (phase === 'credentials-required') {
    return { status: phase }
  }
  if (needsReview) {
    return { status: 'review' }
  }
  if (!botActive) {
    return { status: 'paused' }
  }
  if (!binding.owner && binding.awaitingPair && HOLD_AWAITING_PAIR.has(phase)) {
    return {
      status: 'awaiting-pair',
      ...(LISTENER_STATUS.has(phase) ? { listenerStatus: phase } : {})
    }
  }
  return { status: deliveryRetry && phase === 'listening' ? deliveryRetry : phase }
}
