import { dirname } from 'node:path'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import {
  providerRelayCapabilities,
  type ProviderRelayCapability
} from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelayHost } from './provider-relay-host'
import { waitAtMost } from './provider-relay-bounded-wait'
import type { DaemonToolRelayFront } from '../tool-relay-front/daemon-tool-relay-front'
import type { HelloMessage } from '../protocol/daemon-hello-protocol'

/** How long an older app's connection waits for the kept agents it can't see to end. */
const UNAWARE_APP_WAIT_MS = 3000

type DaemonProviderRelayOptions = {
  tokenPath: string
  appVersion?: string
  entryPath?: string
  protocolVersion: number
  /** This start's hello `launchNonce`; null only for daemons without an identity, which never relay. */
  daemonInstance: string | null
  acceptsWork: () => boolean
  onLiveCountChanged: () => void
  log: DaemonFileLog
}

/** `toolRelayFront` is the front itself, which the connections layer splices into. */
type DaemonProviderRelayIdentity = Partial<
  Record<Exclude<ProviderRelayCapability, 'toolRelayFront'>, true>
> & {
  toolRelayFront?: DaemonToolRelayFront
  /** Holds back an app that can't reattach Windows kept agents until they end (Windows only). */
  beforeHello?: (hello: HelloMessage) => Promise<void> | undefined
}

/** The daemon's chat-agent host and the hello capability that tells an app it may use it. */
export function createDaemonProviderRelays(options: DaemonProviderRelayOptions): {
  relays: ProviderRelayHost
  identity: DaemonProviderRelayIdentity
} {
  const advertised = providerRelayCapabilities(options.protocolVersion)
  const relays = new ProviderRelayHost({
    runtimeDir: dirname(options.tokenPath),
    appVersion: options.appVersion ?? null,
    entryPath: options.entryPath ?? null,
    daemonInstance: options.daemonInstance,
    toolRelayFront: advertised.includes('toolRelayFront'),
    acceptsWork: options.acceptsWork,
    onLiveCountChanged: options.onLiveCountChanged,
    log: (event, details) => options.log.log(event, details)
  })
  const identity: DaemonProviderRelayIdentity = {}
  if (process.platform === 'win32' && relays.supported) {
    // Such an app would start a second agent beside each one it can't see.
    identity.beforeHello = (hello) => {
      if (hello.role !== 'control' || hello.windowsProviderRelay === true) {
        return undefined
      }
      options.log.log('client-hello-unaware', { clientId: hello.clientId })
      return endDetachedRelays(relays)
    }
  }
  for (const capability of relays.supported ? advertised : []) {
    if (capability !== 'toolRelayFront') {
      identity[capability] = true
    }
  }
  if (relays.toolRelayFront) {
    identity.toolRelayFront = relays.toolRelayFront
  }
  return { relays, identity }
}

/** An app from before Windows kept agents can't reattach them, and would start a second agent beside
 *  each; the ones no app holds end first, within a bound, so the chat has one writer. */
async function endDetachedRelays(relays: ProviderRelayHost): Promise<void> {
  const ending = relays
    .list()
    .relays.filter((relay) => !relay.attached && relay.exit === null)
    .map((relay) => relays.close(relay.relayId, 'brief').catch(() => {}))
  await waitAtMost(Promise.all(ending), UNAWARE_APP_WAIT_MS)
}
