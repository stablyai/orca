import { Platform } from 'react-native'
import Constants from 'expo-constants'
import type { HostProfile } from '../host-catalog/host-profile'
import { connectionLogStore } from './connection/persisted-connection-log-store'
import {
  readConnectionDiagnosticsSnapshot,
  readHydratedConnectionLog
} from './connection-diagnostics-screen-data'
import { getReportableConnectionIncidentId } from './connection-diagnostics-analysis'
import {
  buildConnectionDiagnosticsReport,
  formatConnectionLogHistory
} from './connection-diagnostics-report'
import { NATIVE_APP_LOG_ID } from './native-render-log'
import { submitConnectionDiagnostics } from './connection-diagnostics-submission'
import type { DiagnosticsDeviceOperations } from './diagnostics-device-operations'
import { BRIDGE_PROTOCOL_VERSION } from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import {
  readMobileRelayCredentialBundle,
  type MobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import { withTimeout } from '../../../src/shared/concurrency/promise-timeout-fallback'

const relayCredentialReads = new Map<string, Promise<MobileRelayCredentialBundle | null>>()

// The read queues behind every keychain mutation, so taps share one read and one 2 s deadline per
// host; once it lapses, later taps settle at once instead of each waiting again. A fresh read starts only after the native one settles.
function readRelayCredentialForReport(hostId: string): Promise<MobileRelayCredentialBundle | null> {
  const shared = relayCredentialReads.get(hostId)
  if (shared) {
    return shared
  }
  const abandon = new AbortController()
  const read = readMobileRelayCredentialBundle(hostId, abandon.signal)
  const result = withTimeout(read, 2_000, null)
  // Once every waiter has settled, a read still queued behind a mutation skips its native I/O.
  void result.then(() => abandon.abort())
  relayCredentialReads.set(hostId, result)
  void read.catch(() => null).finally(() => relayCredentialReads.delete(hostId))
  return result
}

export function createNativeDiagnosticsOperations(
  host: HostProfile | null,
  context: Parameters<typeof readConnectionDiagnosticsSnapshot>[0],
  liveDesktopAppVersion?: string | null
): DiagnosticsDeviceOperations {
  const versionConnectedAt =
    host && context.getState(host.id) === 'connected' ? context.getLastConnectedAt(host.id) : null
  const appVersion = Constants.expoConfig?.version ?? 'unknown'
  const platform = `${Platform.OS} ${Platform.Version ?? ''}`.trim()
  const readAppLog = () => readHydratedConnectionLog(connectionLogStore, NATIVE_APP_LOG_ID)

  async function readHostReport(paired: HostProfile) {
    const appEntries = await readAppLog()
    const relayCredential = paired.relay ? await readRelayCredentialForReport(paired.id) : undefined
    const snapshot = await readConnectionDiagnosticsSnapshot(context, connectionLogStore, paired.id)
    return {
      incidentId: getReportableConnectionIncidentId({ ...snapshot, endpoint: paired.endpoint }),
      input: {
        hostName: paired.name,
        endpoint: snapshot.activeEndpoint ?? paired.endpoint,
        state: snapshot.state,
        reconnectAttempts: snapshot.reconnectAttempts,
        lastConnectedAt: snapshot.lastConnectedAt,
        platform,
        appVersion,
        desktopAppVersion:
          versionConnectedAt !== null && snapshot.lastConnectedAt === versionConnectedAt
            ? liveDesktopAppVersion
            : null,
        entries: [...snapshot.entries, ...appEntries].sort((left, right) => left.ts - right.ts),
        activePath: snapshot.activePath,
        pendingPath: snapshot.pendingPath,
        bridgeProtocolVersion: BRIDGE_PROTOCOL_VERSION,
        relayCredential
      }
    }
  }

  return {
    async report() {
      if (!host) {
        return `Orca Mobile connection diagnostics\nApp: Orca Mobile ${appVersion} · ${platform}\nNo paired hosts.\n\n${formatConnectionLogHistory(await readAppLog())}`
      }
      const { input } = await readHostReport(host)
      return buildConnectionDiagnosticsReport(input)
    },
    async submit(incidentId) {
      if (!host) {
        return null
      }
      const fresh = await readHostReport(host)
      return fresh.incidentId === incidentId ? submitConnectionDiagnostics(fresh.input) : null
    }
  }
}
