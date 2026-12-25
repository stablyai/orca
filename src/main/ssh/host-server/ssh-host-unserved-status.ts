import type { NodeDistMirrorAttempt } from '../../../shared/node-runtime/node-dist-mirror'
import type { SshManagedServerStatus } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { HostServerOnConnectResult } from './ssh-host-server-on-connect'
import {
  sshHostServerSetupRemedy,
  type SshHostServerSetupRemedy
} from '../../../shared/remote-runtime/ssh/ssh-host-server-setup-remedy'

type UnservedDecision = Extract<HostServerOnConnectResult, { route: 'unserved' }>

// Keep shipped kind:relay wire compatibility even though it now means unserved.
export function unservedServerStatus(
  decision: UnservedDecision
): Extract<SshManagedServerStatus, { kind: 'relay' }> {
  return {
    kind: 'relay',
    reason: decision.reason,
    ...(decision.detail ? { detail: decision.detail } : {}),
    ...(decision.code ? { code: decision.code } : {}),
    ...(decision.terminals !== undefined ? { terminals: decision.terminals } : {}),
    ...(decision.terminalsElsewhere ? { terminalsElsewhere: true } : {}),
    ...(decision.canLeaveBehind ? { canLeaveBehind: true } : {}),
    ...(decision.held ? { held: true } : {}),
    ...(decision.contactLost ? { contactLost: true } : {}),
    ...(decision.nodeDownloadBlocked ? { nodeDownloadBlocked: decision.nodeDownloadBlocked } : {}),
    ...(decision.bridged ? { bridged: true } : {})
  }
}

const HELD_MOVE_MESSAGE =
  'Orca paused moving this host’s projects to its Orca server because it couldn’t confirm the server’s copy. Nothing is lost: the host keeps its projects and stays locked until the move finishes. Connect again to resume. If the server can’t come back, stop or forget it in Settings > Orca on your SSH hosts.'

// Host-fixable reasons carry their own remedy; others fall back to the unsupported-version line.
const UNAVAILABLE_MESSAGES: Record<string, string> = {
  runtime_missing_library:
    'This host is missing a system library that Orca’s server needs, usually libstdc++. Install it on the host (Alpine: apk add libstdc++; Debian or Ubuntu: apt install libstdc++6), then connect again.',
  runtime_noexec:
    'This host doesn’t allow running programs from ~/.orca-remote, so Orca can’t start its server there. This usually means the home folder is mounted with noexec. Ask the host’s administrator to allow running programs there, then connect again.',
  windows_build_unsupported:
    'This host runs a version of Windows older than Windows 10 and Windows Server 2016, so it can’t run Orca’s server. Use a host with a newer version of Windows, or a Linux or macOS host.',
  windows_no_extractor:
    'This Windows host has neither tar.exe nor PowerShell’s Expand-Archive, so Orca can’t unpack its server there. Install Windows PowerShell 5.1 on the host, then connect again.'
}

const CONTACT_LOST_MESSAGE =
  'Orca lost contact with this host while setting up its server. Nothing on the host was stopped. Connect again to continue.'

const NODE_DOWNLOAD_BLOCKED_MESSAGES: Record<NodeDistMirrorAttempt, string> = {
  unset:
    'Neither this computer nor this host could download Node.js, which Orca’s server needs. Set a Node.js download mirror in Settings > Advanced > Network, or check the network on both machines, then connect again.',
  tried:
    'Neither this computer nor this host could download Node.js, including from the Node.js download mirror. Check the mirror in Settings > Advanced > Network, then connect again.',
  unsupported:
    'Neither this computer nor this host could download Node.js, which Orca’s server needs. Check the network or proxy on both machines, then connect again.'
}

const DESKTOP_ONLY_NODE_DOWNLOAD_BLOCKED_MESSAGES: Record<NodeDistMirrorAttempt, string> = {
  unset:
    'This computer couldn’t download Node.js, which Orca’s server needs on this host. Set a Node.js download mirror in Settings > Advanced > Network, or check this computer’s network, then connect again.',
  tried:
    'This computer couldn’t download Node.js, including from the Node.js download mirror. Check the mirror in Settings > Advanced > Network, then connect again.',
  unsupported:
    'This computer couldn’t download Node.js, which Orca’s server needs on this host. Check this computer’s network or proxy, then connect again.'
}

const SETUP_REMEDY_MESSAGES: Record<SshHostServerSetupRemedy, string> = {
  retry: 'Orca couldn’t start its server on this host. Try connecting again.',
  'free-host-space':
    'This host doesn’t have enough free disk space for Orca to keep a backup of its server data while starting it. Free up space on the host, then connect again.',
  'stop-unmanaged-runtime':
    'An Orca server this app didn’t start still appears to be using this host’s Orca data. Stop it on the host, then connect again. This host’s Details, in Settings > SSH Hosts, names its process.',
  'see-details':
    'Orca couldn’t start its server on this host. The cause is in this host’s Details, in Settings > SSH Hosts.'
}

/** Reuse untranslated status wording for logs/clients without the catalog. */
export function unservedHostServerMessage(decision: UnservedDecision): string {
  if (decision.held && (decision.reason === 'failed' || decision.reason === 'deferred')) {
    return HELD_MOVE_MESSAGE
  }
  switch (decision.reason) {
    case 'orcad_unavailable':
      return (
        (decision.detail && UNAVAILABLE_MESSAGES[decision.detail]) ||
        'This SSH host isn’t supported by this version of Orca. To keep using it, install an older version of Orca.'
      )
    case 'relay_terminals_live':
    case 'relay_terminals_unverifiable':
      return 'Terminals started by an older version of Orca are still running on this host, and they don’t stop on their own. Close them in that version of Orca or end them on the host, then reconnect.'
    case 'refused':
      return decision.detail ?? 'Orca couldn’t set up its server on this host.'
    case 'source_changed':
      return 'This computer has projects or folders for this host that its Orca server doesn’t have yet, often added by an older version of Orca. Move them to this host’s Orca server in SSH Hosts settings to continue.'
    case 'deferred':
    case 'failed':
      if (decision.contactLost) {
        return CONTACT_LOST_MESSAGE
      }
      return decision.nodeDownloadBlocked
        ? (decision.nodeDownloadBlocked.hostDownloadSkipped
            ? DESKTOP_ONLY_NODE_DOWNLOAD_BLOCKED_MESSAGES
            : NODE_DOWNLOAD_BLOCKED_MESSAGES
          )[decision.nodeDownloadBlocked.mirror]
        : SETUP_REMEDY_MESSAGES[sshHostServerSetupRemedy(decision.code)]
  }
}
