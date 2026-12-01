import type { AcpSessionModelDiscovery } from './acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { runAgentModelCatalogListing } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'

export async function acpListingSessionLaunch(input: {
  spec: AcpLaunchSpec
  listing: AcpSessionModelDiscovery
  launch: ProviderProcessLaunch
  prefixArgs: string[]
  sessionCwd: string
  storage?: string
  model?: string
  signal?: AbortSignal
  runListing?: typeof runAgentModelCatalogListing
}): Promise<ProviderProcessLaunch> {
  const { spec, listing, launch, prefixArgs, storage, signal } = input
  const { ephemeralSession } = listing
  const base = { ...launch, cwd: listing.startsInChatFolder ? input.sessionCwd : launch.cwd }
  const configuredModel = await ephemeralSession?.configuredModel?.(launch.env ?? {}, (args) =>
    (input.runListing ?? runAgentModelCatalogListing)(
      { ...base, args: [...prefixArgs, ...args] },
      { site: `${spec.agent}-listing-config`, signal }
    )
  )
  return {
    ...base,
    args: [
      ...prefixArgs,
      ...spec.args({ fullAccess: false, pluginDirs: [], model: input.model ?? configuredModel }),
      ...(ephemeralSession?.args ?? []),
      ...(storage && listing.sessionFolderArgs ? listing.sessionFolderArgs(storage) : [])
    ],
    ...(ephemeralSession?.env ? { env: { ...launch.env, ...ephemeralSession.env } } : {})
  }
}
