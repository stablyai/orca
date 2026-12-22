import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  wslDistroStoppedMessage,
  wslDistroUnverifiableMessage
} from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

export function codexUnavailable(
  error: string,
  status: 'error' | 'unavailable'
): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status
  }
}

/** A background poll must not start a stopped distro (E9); the home gate ran before slow awaits. */
export async function stoppedWslHomeRefusal(
  codexHomePath: string
): Promise<ProviderRateLimits | null> {
  const blocked = await blockedWslDistroForPath(codexHomePath)
  if (!blocked) {
    return null
  }
  return codexUnavailable(
    blocked.state === 'stopped'
      ? wslDistroStoppedMessage(blocked.distro, false)
      : wslDistroUnverifiableMessage(blocked.distro),
    'error'
  )
}
