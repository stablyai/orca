import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  DESKTOP_USAGE_READING_METHOD,
  DesktopUsageReadingSchema,
  type DesktopUsageReading
} from '#shared/backend/desktop-http-contract'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'

type Reply<T> = T extends { provider: 'minimax-clear' }
  ? void
  : T extends { provider: 'cursor' }
    ? { result: ProviderRateLimits; summary: 'accepted' | 'rejected' | 'failed' }
    : ProviderRateLimits

export let cookieLimitReader:
  | (<T extends DesktopUsageReading>(request: T, signal?: AbortSignal) => Promise<Reply<T>>)
  | undefined

export function installCookieLimitReader(
  control: Pick<BackendPortRpc, 'call'>,
  lifetime: AbortSignal
): () => void {
  cookieLimitReader = async <T extends DesktopUsageReading>(request: T, signal?: AbortSignal) => {
    // Project proxy settings before posting. Callers can supply the entire settings object.
    const params = DesktopUsageReadingSchema.parse(request)
    const reply = await control.call(
      DESKTOP_USAGE_READING_METHOD,
      params,
      signal ? AbortSignal.any([signal, lifetime]) : lifetime
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the private port pairs this build with its desktop handler.
    return reply as Reply<T>
  }
  return () => {
    cookieLimitReader = undefined
  }
}
