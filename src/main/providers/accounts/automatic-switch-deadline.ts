import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'

export const SWITCH_BOUNDED_TIMEOUT = Symbol('switch-bounded-timeout')
export const SWITCH_LOCAL_OP_TIMEOUT_MS = 15_000

/** Awaits `promise` up to `deadlineAt`, throwing `onTimeout` on expiry and rethrowing rejections. */
export async function boundedSwitchAwait<T>(
  promise: Promise<T>,
  deadlineAt: number,
  now: () => number,
  onTimeout: unknown = SWITCH_BOUNDED_TIMEOUT
): Promise<T> {
  const ms = deadlineAt - now()
  if (ms <= 0) {
    void promise.catch(() => {})
    throw onTimeout
  }
  const r = await withTimeoutResult(
    promise.then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e })
    ),
    ms
  )
  if (!r.ok) {
    throw onTimeout
  }
  if (!r.value.ok) {
    throw r.value.e
  }
  return r.value.v
}

export function onTimedOutSelect<T extends { activeAccountId: string | null } | undefined>(
  promise: Promise<T> | undefined,
  expectedId: string,
  onSettled: (committed: boolean, error?: unknown) => void | Promise<void>
): void {
  void promise
    ?.then(
      (v) => onSettled(v?.activeAccountId === expectedId),
      (e: unknown) => onSettled(false, e)
    )
    .catch(() => {})
}
