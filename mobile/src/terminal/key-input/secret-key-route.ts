import { MOBILE_RELAY_TERMINAL_INSTALLATION_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { TERMINAL_INPUT_SEND_OPTIONS } from '../input-delivery/terminal-send-request'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../worktree/execution-hosts/server-route-rpc-client'

export type SecretKeyRoute = {
  client: RpcClient
  name: string
  installationId?: string
  installationCurrent?: () => boolean
}

export function secretKeySendOptions(route: SecretKeyRoute) {
  return route.installationId
    ? {
        ...TERMINAL_INPUT_SEND_OPTIONS,
        envelope: { expectedRelayInstallationId: route.installationId }
      }
    : TERMINAL_INPUT_SEND_OPTIONS
}

export function sameSecretKeyRoute(
  expected: SecretKeyRoute,
  actual: SecretKeyRoute | null
): boolean {
  return (
    actual?.client === expected.client &&
    actual.name === expected.name &&
    actual.installationId === expected.installationId
  )
}

export async function secretKeyRoute(
  client: RpcClient,
  name: string,
  capabilities: readonly string[],
  executionHost: `runtime:${string}` | null
): Promise<SecretKeyRoute | null> {
  if (executionHost === null) {
    return { client, name }
  }
  if (
    !relaysToServers(client, capabilities) ||
    !capabilities.includes(MOBILE_RELAY_TERMINAL_INSTALLATION_CAPABILITY)
  ) {
    throw Object.assign(new Error('Secret key relay unsupported'), {
      code: 'ERR_RELAY_UNSUPPORTED'
    })
  }
  const feed = relayHostsFeed(client)
  const hosts = await feed.readAll({ refresh: true })
  const server = hosts?.find((entry) => entry.hostId === executionHost && entry.relay === 'ready')
  if (!server?.label.trim() || !server.installationId?.trim()) {
    return null
  }
  return {
    client: serverRouteRpcClient(client, executionHost),
    name: server.label,
    installationId: server.installationId,
    installationCurrent: () =>
      feed
        .getLastReadSnapshot()
        ?.some(
          (entry) =>
            entry.hostId === executionHost &&
            entry.relay === 'ready' &&
            entry.installationId === server.installationId
        ) === true
  }
}
