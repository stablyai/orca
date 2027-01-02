import { supportsMobileExistingAgentLaunch } from './mobile-existing-agent-launch'

// No fallback may type prompts into bare shells; unverified status is not evidence the host needs an update.
export type MobileAgentLaunchAvailability =
  | 'checking'
  | 'available'
  | 'update-required'
  | 'unverified'

type MobileAgentLaunchHostStatus = {
  hostCapabilities: readonly string[]
  statusPending: boolean
  statusReadable: boolean
}

export function resolveMobileAgentLaunchAvailability(
  host: MobileAgentLaunchHostStatus
): MobileAgentLaunchAvailability {
  if (supportsMobileExistingAgentLaunch(host.hostCapabilities)) {
    return 'available'
  }
  if (host.statusPending) {
    return 'checking'
  }
  // Only a host that answered without the capability is too old to update.
  return host.statusReadable ? 'update-required' : 'unverified'
}

/** Whether a launch's notice has anything to draw. */
export function saysAgentLaunch(notice: {
  availability: MobileAgentLaunchAvailability
  success: string | null
  error: string | null
  warning: string | null
  hostUpdate?: boolean
}): boolean {
  return Boolean(
    notice.availability === 'update-required' ||
    notice.availability === 'unverified' ||
    notice.hostUpdate ||
    notice.error ||
    notice.warning ||
    notice.success
  )
}
