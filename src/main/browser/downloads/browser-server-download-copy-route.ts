// Where a download copy's stream and release go. A page on a WSL host reached through a paired
// machine is copied over that machine's relay, naming the host, and checked on its pairing.
import {
  parseRelayedWslHostEnvironmentId,
  relayedWslExecutionHost
} from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { withBrowserPaneUiRuntimeRpcSource } from '../../../shared/remote-runtime/rpc/runtime-rpc-feature-interaction-source'
import { getRuntimeEnvironmentRegistryRoot } from '../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { relayedWslHostCall } from '../../ipc/runtime-environments/relayed-wsl/relayed-wsl-host-calls'
import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'

const COPY_RELEASE_TIMEOUT_MS = 10_000

export type BrowserServerDownloadCopyRoute = {
  /** The paired machine whose socket carries the stream, and whose pairing the copy pins. */
  machineId: string
  /** Set for a relayed WSL host: the stream rides the machine's relay to this host. */
  executionHost?: `runtime:${string}`
}

export function browserServerDownloadCopyRoute(
  environmentId: string
): BrowserServerDownloadCopyRoute {
  const relayed = parseRelayedWslHostEnvironmentId(environmentId)
  return relayed
    ? { machineId: relayed.pairedEnvironmentId, executionHost: relayedWslExecutionHost(relayed) }
    : { machineId: environmentId }
}

/** Frees the server's copy nobody will finish. Never a person's act: it must not wake a host. */
export function releaseBrowserServerDownloadCopy(
  environmentId: string,
  copyId: string,
  expectedEnvironmentPairingRevision: number | undefined
): Promise<unknown> {
  const root = getRuntimeEnvironmentRegistryRoot()
  const method = 'browser.releaseDownloadCopy'
  const params = withBrowserPaneUiRuntimeRpcSource({ copyId })
  return (
    relayedWslHostCall(root, {
      selector: environmentId,
      method,
      params,
      timeoutMs: COPY_RELEASE_TIMEOUT_MS,
      expectedEnvironmentPairingRevision,
      background: true
    }) ??
    callRuntimeEnvironment(
      root,
      environmentId,
      method,
      params,
      COPY_RELEASE_TIMEOUT_MS,
      expectedEnvironmentPairingRevision,
      undefined,
      { background: true }
    )
  )
}
