import type { Translate } from '@/i18n/use-translate'
import type { WindowsMobileFirewallStatus } from '#shared/remote-runtime/pairing/windows-mobile-firewall'

type SupportedFirewallStatus = Extract<WindowsMobileFirewallStatus, { supported: true }>

type WindowsFirewallProblem = 'public-network' | 'blocking-rule' | 'missing-rule'

/** What keeps a phone from reaching this PC; null when nothing does, or nothing here can fix it. */
export function windowsFirewallProblem(
  status: SupportedFirewallStatus
): WindowsFirewallProblem | null {
  if (status.networkCategory === 'public') {
    return 'public-network'
  }
  // Why: a Private-profile allow rule cannot help on managed domain networks.
  if (status.networkCategory === 'domain' || !status.privateFirewallEnabled) {
    return null
  }
  if (status.blockingRuleDetected) {
    return 'blocking-rule'
  }
  return status.ruleAllowed ? null : 'missing-rule'
}

/** Stricter than finding no problem: an inspection that could not run proves nothing. */
export function isWindowsFirewallRepairVerified(status: SupportedFirewallStatus): boolean {
  return (
    !status.privateFirewallEnabled ||
    (status.ruleAllowed && !status.blockingRuleDetected && status.inspectionAvailable)
  )
}

export function windowsFirewallProblemCopy(
  problem: WindowsFirewallProblem,
  port: number,
  t: Translate
): { title: string; description: string } {
  switch (problem) {
    case 'public-network':
      return {
        title: t(
          'auto.components.mobile.WindowsFirewallNotice.public-title',
          'Windows marks this network as public'
        ),
        description: t(
          'auto.components.mobile.WindowsFirewallNotice.public-description',
          'Change this trusted Wi-Fi network to Private before allowing Orca Mobile connections.'
        )
      }
    case 'blocking-rule':
      return {
        title: t(
          'auto.components.mobile.WindowsFirewallNotice.blocked-title',
          'Windows may be blocking Orca Mobile'
        ),
        description: t(
          'auto.components.mobile.WindowsFirewallNotice.blocked-description',
          'An existing inbound Block rule can override the pairing exception. Repair removes conflicting TCP rules for this Orca app, then allows port {{port}} on Private networks.',
          { port }
        )
      }
    case 'missing-rule':
      return {
        title: t(
          'auto.components.mobile.WindowsFirewallNotice.missing-title',
          'Allow phone connections through Windows Firewall'
        ),
        description: t(
          'auto.components.mobile.WindowsFirewallNotice.missing-description',
          'Windows may block the pairing server. Add a rule for this Orca app and TCP port {{port}} on Private networks.',
          { port }
        )
      }
  }
}
