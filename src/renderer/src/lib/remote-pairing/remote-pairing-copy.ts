import type {
  HostAccessLinkErrorKind,
  RemotePairingEndpointKind
} from '../../../../shared/remote-runtime/pairing/remote-pairing-address'
import type { RemotePairingFailureKind } from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function translateHostAccessLinkError(
  kind: HostAccessLinkErrorKind,
  t: Translate = translate
): string {
  switch (kind) {
    case 'invalid-input':
      return t(
        'auto.lib.remotePairingCopy.invalidInput',
        'Enter a Topo access link or bare pairing code.'
      )
    case 'extra-text-or-quotes':
      return t(
        'auto.lib.remotePairingCopy.extraTextOrQuotes',
        'Remove surrounding quotes or extra text around the topo://pair?... link.'
      )
    case 'whitespace-in-code':
      return t(
        'auto.lib.remotePairingCopy.whitespaceInCode',
        'This pairing code contains spaces or line breaks. Copy it as a single unbroken line.'
      )
    case 'incomplete-code':
      return t(
        'auto.lib.remotePairingCopy.incompleteCode',
        'This pairing code looks incomplete or cut off. Copy the full link and try again.'
      )
    case 'expired-link':
      return t(
        'auto.lib.remotePairingCopy.expiredLink',
        'This access link has expired. Generate a new link on the other host.'
      )
    case 'unsupported-version':
      return t(
        'auto.lib.remotePairingCopy.unsupportedVersion',
        'This access link uses an unsupported version. Update Topo on both devices and generate a new link.'
      )
    case 'incompatible-payload':
      return t(
        'auto.lib.remotePairingCopy.incompatiblePayload',
        'This access link is invalid or incompatible with this version of Topo. Generate a new link on the other host.'
      )
    case 'mobile-only':
      return t(
        'auto.lib.remotePairingCopy.mobileOnly',
        'This link grants mobile-only access. Generate a link for another Topo client.'
      )
    case 'invalid-destination':
      return t(
        'auto.lib.remotePairingCopy.invalidDestination',
        'This access link contains an invalid destination.'
      )
    case 'unsupported-destination':
      return t(
        'auto.lib.remotePairingCopy.unsupportedDestination',
        'This access link contains an unsupported destination.'
      )
    case 'non-connectable-destination':
      return t(
        'auto.lib.remotePairingCopy.nonConnectableDestination',
        'This access link contains a non-connectable destination.'
      )
  }
}

export function translateRemotePairingEndpointKind(
  kind: RemotePairingEndpointKind,
  t: Translate = translate
): string {
  switch (kind) {
    case 'loopback':
      return t('auto.lib.remotePairingCopy.loopback', 'Loopback')
    case 'tailscale':
      return t('auto.lib.remotePairingCopy.tailscale', 'Tailscale address')
    case 'vpn':
      return t('auto.lib.remotePairingCopy.vpn', 'VPN address')
    case 'lan':
      return t('auto.lib.remotePairingCopy.lan', 'Private LAN address')
    case 'public':
      return t('auto.lib.remotePairingCopy.public', 'Public address')
    case 'custom':
      return t('auto.lib.remotePairingCopy.custom', 'Custom hostname')
  }
}

export function translateRemotePairingFailureDescription(
  kind: RemotePairingFailureKind,
  endpoint: string | null,
  t: Translate = translate
): string {
  switch (kind) {
    case 'host-identity-mismatch':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.identityMismatchHelp',
        'Topo reached {{endpoint}}, but that host does not match this link. Generate a new link on the other host.',
        { endpoint: endpoint ?? 'Topo' }
      )
    case 'access-link-invalid':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.invalidLinkHelp',
        'Generate a new access link on the other host and try again.'
      )
    case 'protocol-incompatible':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.incompatibleHelp',
        'Update Topo on this device and the other host, then try again.'
      )
    case 'connection-interrupted':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.interruptedHelp',
        'The connection stopped during verification. Check the network or SSH tunnel and try again.'
      )
    case 'environment-save-failed':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.saveFailedHelp',
        'The host was verified, but Topo could not save it. Check the name and local settings storage, then try again.'
      )
    case 'different-server':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.differentServerHelp',
        'This pairing link is for a different server. Create the link on the server you are re-pairing.'
      )
    case 'device-approval-pending':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.approvalPendingHelp',
        'The other host requires approval for new devices. Pairing continues once someone there approves it.'
      )
    case 'device-approval-denied':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.approvalDeniedHelp',
        'Ask for a new access link on the other host to try again.'
      )
    case 'device-approval-expired':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.approvalExpiredHelp',
        'Nobody approved this device within 10 minutes. Ask for a new access link on the other host.'
      )
    case 'host-unreachable':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.unavailableHelp',
        'Make sure Topo is running on the other host and that the network or SSH tunnel can reach {{endpoint}}.',
        { endpoint: endpoint ?? 'Topo' }
      )
  }
}
