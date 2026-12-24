import type { MobilePushToken } from './push-token'

const TOKEN_TIMEOUT_MS = 2_000

/** A native token request can stay pending; give up on it without failing the caller. */
export async function pushTokenOrTimeout(
  pending: Promise<MobilePushToken | null>
): Promise<MobilePushToken | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    pending,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TOKEN_TIMEOUT_MS)
    })
  ]).finally(() => clearTimeout(timer))
}
