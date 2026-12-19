import type { KimiBalance } from '../../shared/agent-usage/kimi-api'

/** A late response can extend the deadline for its own key, even after replacement. */
export function createRetryDeadlines() {
  const deadlines = new Map<string, number>()
  function active(identity: string | null) {
    const deadline = identity && deadlines.get(identity)
    return deadline && deadline > Date.now() ? deadline : null
  }
  function record(identity: string, retryAt: number) {
    const now = Date.now()
    for (const [key, deadline] of deadlines) {
      if (deadline <= now) {
        deadlines.delete(key)
      }
    }
    deadlines.set(identity, Math.max(retryAt, deadlines.get(identity) ?? 0))
  }
  function apply(identity: string | null, value: KimiBalance): KimiBalance {
    const retryAt = active(identity)
    return retryAt &&
      value.configured &&
      value.error !== 'unauthorized' &&
      value.error !== 'forbidden'
      ? { ...value, error: 'limited', retryAt }
      : value
  }
  return { active, record, apply }
}
