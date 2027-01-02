import type { Translate } from '../i18n/mobile-i18n'
import { endpointPort } from '../transport/hosts/host-endpoint'
import { hasTailscale } from '../tailscale/tailscale'

export type TroubleshootSection = {
  id: string
  title: string
  steps: string[]
}

export function troubleshootCommonIssues(
  t: Translate,
  endpoints: readonly string[] = []
): TroubleshootSection[] {
  const ports = new Set(
    endpoints.map((endpoint) => {
      const port = endpointPort(endpoint)
      if (port) {
        return port
      }
      try {
        const url = new URL(endpoint)
        if (url.protocol === 'wss:') {
          return '443'
        }
        if (url.protocol === 'ws:') {
          return '80'
        }
      } catch {
        // Unreadable legacy endpoints keep the default firewall advice.
      }
      return '6768'
    })
  )
  if (ports.size === 0) {
    ports.add('6768')
  }
  return [
    {
      id: 'wifi',
      title: t('diagnostics.troubleshootCommonIssues.wifiIssue', 'Not on the same Wi-Fi'),
      steps: [
        t(
          'diagnostics.troubleshootCommonIssues.relayAnywhere',
          'With Orca Relay you don’t need the same Wi-Fi. It connects from anywhere.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.sameNetwork',
          'Without Relay, your phone and computer must be on the same network, or both on Tailscale.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.reconnectWifi',
          'Try reconnecting WiFi on both devices.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.getRelay',
          'To use Relay, sign in to Orca on your computer and pair again.'
        )
      ]
    },
    ...Array.from(ports, (port) => ({
      id: `firewall-${port}`,
      title: t('diagnostics.troubleshootCommonIssues.firewallIssue', 'Port {{port}} is blocked', {
        port
      }),
      steps: [
        t(
          'diagnostics.troubleshootCommonIssues.macosFirewall',
          'macOS: System Settings → Network → Firewall — allow Orca.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.windowsFirewall',
          'Windows: Defender Firewall → Allow app — enable Orca for Private networks.'
        ),
        t('diagnostics.troubleshootCommonIssues.linuxFirewall', 'Linux: sudo ufw allow {{port}}', {
          port
        }),
        t(
          'diagnostics.troubleshootCommonIssues.restrictedNetwork',
          'Work and school networks may block direct connections. Try a personal hotspot.'
        )
      ]
    })),
    {
      id: 'desktop',
      title: t(
        'diagnostics.troubleshootCommonIssues.desktopIssue',
        'Orca isn’t running on the computer'
      ),
      steps: [
        t(
          'diagnostics.troubleshootCommonIssues.openDesktop',
          'Orca must be open on your computer to accept connections.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.restartDesktop',
          'Try restarting Orca — the companion server starts on launch.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.pairAfterUpdate',
          'After an update, you may need to re-pair via QR code.'
        )
      ]
    },
    {
      id: 'timeout',
      title: t('diagnostics.troubleshootCommonIssues.timeoutIssue', 'The connection times out'),
      steps: [
        t(
          'diagnostics.troubleshootCommonIssues.wifiSignal',
          'Check WiFi signal strength on your phone.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.retryHost',
          'Go back to your computers and tap one to try again.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.restartBothApps',
          'Restart both apps if timeouts persist.'
        )
      ]
    },
    {
      id: 'tailscale',
      title: t('diagnostics.troubleshootCommonIssues.tailscaleIssue', 'Tailscale can’t reach it'),
      steps: [
        t(
          'diagnostics.troubleshootCommonIssues.keepTailscaleOn',
          'Addresses like 100.x.x.x or *.ts.net connect through Tailscale. Keep it on.'
        ),
        ...(hasTailscale()
          ? [
              t(
                'tailscale.diagnostics',
                'For built-in Tailscale, check Settings → Tailscale in Orca. Reconnect there or finish signing in. The Tailscale app is optional.'
              )
            ]
          : [
              t(
                'diagnostics.troubleshootCommonIssues.restartTailscale',
                'iOS/Android can silently wedge the tunnel: toggle Tailscale off and back on in the Tailscale app.'
              ),
              t(
                'diagnostics.troubleshootCommonIssues.updateTailscale',
                'Update the Tailscale app — recent releases fix reconnect bugs.'
              )
            ]),
        t(
          'diagnostics.troubleshootCommonIssues.checkTailnet',
          'Check that the computer is awake and shows as connected in your tailnet.'
        )
      ]
    },
    {
      id: 'vpn',
      title: t('diagnostics.troubleshootCommonIssues.vpnIssue', 'Another VPN is on'),
      steps: [
        t(
          'diagnostics.troubleshootCommonIssues.vpnRouting',
          'Non-Tailscale VPNs can route local traffic through a remote server.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.disableVpn',
          'Disable that VPN or enable split tunneling / "Allow LAN".'
        )
      ]
    },
    {
      id: 'notifications',
      title: t(
        'diagnostics.troubleshootCommonIssues.notificationsIssue',
        'Notifications don’t arrive'
      ),
      steps: [
        t(
          'diagnostics.troubleshootCommonIssues.allowNotifications',
          'Check that system settings allow Orca notifications and that Focus or Do Not Disturb is off.'
        ),
        t(
          'diagnostics.troubleshootCommonIssues.notificationNetwork',
          'Try cellular or another Wi-Fi network. If alerts arrive after switching, your network may be delaying delivery.'
        )
      ]
    }
  ]
}
