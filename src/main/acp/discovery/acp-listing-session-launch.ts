import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { join } from 'node:path'
import { acpRunFolder } from '../launch/acp-private-temp'
import type { AcpSessionModelDiscovery } from './acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import {
  AgentModelCatalogProbeError,
  runAgentModelCatalogListing
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'

export async function acpListingFolder(
  listing: AcpSessionModelDiscovery,
  workspace: string,
  dataDirectory: string,
  agent: string
) {
  const inPrivateFolder = listing.inPrivateFolder || !workspace
  const folder =
    listing.argsInSessionFolder || inPrivateFolder
      ? await (listing.createSessionFolder?.(dataDirectory) ??
          acpRunFolder(join(dataDirectory, 'acp-listing-sessions', agent)))
      : null
  return { folder, sessionCwd: inPrivateFolder && folder ? folder.path : workspace }
}

export async function acpListingSessionLaunch(input: {
  spec: AcpLaunchSpec
  listing: AcpSessionModelDiscovery
  launch: ProviderProcessLaunch
  prefixArgs: string[]
  sessionCwd: string
  resolved: { antigravityChatAuth?: AntigravityChatAuthConfig }
  storage?: string
  model?: string
  signal?: AbortSignal
  runListing?: typeof runAgentModelCatalogListing
}): Promise<ProviderProcessLaunch> {
  const { spec, listing, launch, prefixArgs, storage, signal } = input
  const { ephemeralSession } = listing
  const base = { ...launch, cwd: listing.startsInChatFolder ? input.sessionCwd : launch.cwd }
  signal?.throwIfAborted()
  const model =
    input.model ??
    (await ephemeralSession?.configuredModel?.(launch.env ?? {}, (args) =>
      (input.runListing ?? runAgentModelCatalogListing)(
        { ...base, args: [...prefixArgs, ...args] },
        { site: `${spec.agent}-listing-config`, signal }
      ).catch((error: unknown) => {
        // A failed default lookup leaves selection to the listing session itself.
        if (!(error instanceof AgentModelCatalogProbeError) || error.reason === 'stopped') {
          throw error
        }
        return ''
      })
    ))
  signal?.throwIfAborted()
  const args = spec.args({ fullAccess: false, pluginDirs: [], model })
  const listed =
    storage && listing.argsInSessionFolder
      ? await listing.argsInSessionFolder(storage, args, launch.env ?? {}, input.resolved)
      : args
  return {
    ...base,
    args: [...prefixArgs, ...listed, ...(ephemeralSession?.args ?? [])],
    ...(ephemeralSession?.env ? { env: { ...launch.env, ...ephemeralSession.env } } : {})
  }
}
