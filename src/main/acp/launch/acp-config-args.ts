import { join } from 'node:path'
import { runAgentModelCatalogListing } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import type { AcpLaunchInvocation } from './acp-launch-invocation'

export type AcpPrepareConfigArgs = (input: {
  env: Readonly<Record<string, string>>
  dataDirectory: string
  dumpConfig(): Promise<string>
}) => Promise<{ args: string[]; release: () => Promise<void> } | undefined>

function dumpAcpConfig(launch: ProviderProcessLaunch, signal?: AbortSignal): Promise<string> {
  return runAgentModelCatalogListing(
    { ...launch, args: [...launch.args, '--dump-config'] },
    { site: 'acp-config-dump', signal }
  )
}

export function acpListingConfig(
  launch: ProviderProcessLaunch & { env: Record<string, string> },
  antigravityChatAuth: AntigravityChatAuthConfig | undefined,
  signal?: AbortSignal
) {
  return {
    env: launch.env,
    antigravityChatAuth,
    dumpConfig: () => dumpAcpConfig(launch, signal)
  }
}

export function acpCommandListingConfig(
  launch: AcpLaunchInvocation & Pick<ProviderProcessLaunch, 'cwd'>,
  args: string[],
  signal: AbortSignal
) {
  return acpListingConfig(
    { ...launch, args: [...launch.prefixArgs, ...args] },
    launch.antigravityChatAuth,
    signal
  )
}

export async function applyAcpConfigArgs(
  launch: AcpStructuredLaunch,
  dataDirectory: string,
  assertCurrent: () => void,
  onError: (error: unknown) => never
): Promise<AcpStructuredLaunch> {
  const prepare = launch.spec.prepareConfigArgs
  if (!prepare || launch.kept === 'only' || launch.allowUserOverrides === false) {
    return launch
  }
  let config: Awaited<ReturnType<AcpPrepareConfigArgs>>
  try {
    assertCurrent()
    config = await prepare({
      env: launch.env,
      dataDirectory: join(dataDirectory, 'acp-config'),
      dumpConfig: () => dumpAcpConfig(launch)
    })
    assertCurrent()
    if (!config) {
      return launch
    }
    const { args, release } = config
    return {
      ...launch,
      args: [...launch.args, ...args],
      release: async () => {
        try {
          await launch.release?.()
        } finally {
          await release()
        }
      }
    }
  } catch (error) {
    await config?.release().catch(() => undefined)
    await launch.release?.().catch(() => undefined)
    assertCurrent()
    return launch.kept ? { ...launch, kept: 'only' } : onError(error)
  }
}
