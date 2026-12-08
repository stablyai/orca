// What a chat's or probe's launch runs, and what resolving it reads.
import type {
  StructuredAgentCommand,
  StructuredAgentCommandSettings,
  StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { withoutCallerIdentity } from '../../runtime/agent-session/environment/structured-session-child-env'
import type { AcpKeptLaunch, AcpLaunchSpec } from './acp-launch-contract'
import type { AcpStructuredLaunchPartDeps } from './acp-structured-launch-resolution'

export type AcpLaunchSettings = StructuredAgentCommandSettings &
  Partial<Pick<GlobalSettings, 'antigravityChatAuth'>>

export type AcpLaunchInvocationDeps = {
  operation?: StructuredAgentResolutionOperation
  /** Reread per acquisition. */
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveLaunchEnv?: (agent: string) => Record<string, string>
  /** Reread per acquisition; absent uses the stock command. */
  resolveCommandSettings?: () => AcpLaunchSettings
  /** Optional environment refresh after a missing-program lookup. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Resolves relative PATH entries against the launch directory. */
  resolveWorkingDirectory?: () => Promise<string> | string
  /** The chat launching: one whose agent the terminal host kept reattaches without its program. */
  chat?: string
} & Pick<
  AcpStructuredLaunchPartDeps,
  'resolveCommand' | 'homePath' | 'inheritedEnv' | 'dataDirectory'
>

/** What a launch runs, and the spec of the backend the account home pins. */
export type AcpLaunchInvocation = StructuredAgentCommand & {
  /** The managed release's version, when the launch runs one. */
  version?: string
  kept?: AcpKeptLaunch
  env: Record<string, string>
  envToDelete: string[]
  spec: AcpLaunchSpec
  antigravityChatAuth?: AntigravityChatAuthConfig
}

/** The working directory a launch's process spawns in; see `AcpLaunchSpec.processCwd`. */
export async function acpProcessCwd(launch: {
  spec: Pick<AcpLaunchSpec, 'processCwd'>
  cwd: string
  env: Readonly<Record<string, string | undefined>>
}): Promise<string> {
  return (await launch.spec.processCwd?.({ cwd: launch.cwd, env: launch.env })) ?? launch.cwd
}

/** Resolves user launch overrides (filtered user args and fullAccess under `own`), gated off for read-only/tool-free runs. */
export async function resolveAcpLaunchUserOverrides(
  invocation: Pick<AcpLaunchInvocation, 'spec' | 'env' | 'kept'>,
  basis: Pick<StructuredAgentLaunchBasis, 'permissionMode' | 'readOnly' | 'toolFree' | 'record'>,
  resolveLaunchArgs?: () => Promise<string[]> | string[],
  cwd?: string
): Promise<{
  userArgs: string[]
  kept: AcpKeptLaunch | undefined
  fullAccess: boolean
  configuredModel: string | undefined
}> {
  const { spec, env } = invocation
  const allowUserOverrides = !basis.readOnly && !basis.toolFree
  let { kept } = invocation
  let userArgs: string[] = []
  if (allowUserOverrides && kept !== 'only' && spec.userLaunchArgs) {
    try {
      const raw = resolveLaunchArgs ? await resolveLaunchArgs() : (basis.record.launchArgs ?? [])
      userArgs = spec.userLaunchArgs(raw, env, cwd)
    } catch (error) {
      if (!kept) {
        throw error
      }
      kept = 'only'
    }
  }
  const fullAccess =
    allowUserOverrides &&
    (basis.permissionMode === 'full-access' ||
      (basis.permissionMode === 'own' &&
        (await spec.ownPermissionGrantsFullAccess?.(env)) === true))
  const configuredModel =
    allowUserOverrides &&
    !agentSessionProviderHandleChainHead(basis.record.providerHandleChain) &&
    !basis.record.options?.model
      ? await spec.configuredModel?.(env)
      : undefined
  return { userArgs, kept, fullAccess, configuredModel }
}

/** The environment a launch's process gets; see `AcpLaunchSpec.sharedToolProcess`. */
export function acpProcessEnvironment(launch: {
  spec: AcpLaunchSpec
  env: Record<string, string>
  envToDelete: string[]
}): { env: Record<string, string>; envToDelete: string[] } {
  return launch.spec.sharedToolProcess
    ? withoutCallerIdentity(launch.env, launch.envToDelete)
    : { env: launch.env, envToDelete: launch.envToDelete }
}
