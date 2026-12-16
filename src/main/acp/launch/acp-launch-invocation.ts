// What a chat's or probe's launch runs, and what resolving it reads.
import type {
  StructuredAgentCommand,
  StructuredAgentCommandSettings,
  StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { withoutCallerIdentity } from '../../runtime/agent-session/environment/structured-session-child-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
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
  basis: Pick<StructuredAgentLaunchBasis, 'permissionMode' | 'readOnly' | 'toolFree'> & {
    record: Pick<StructuredAgentLaunchBasis['record'], 'launchArgs'>
  },
  resolveLaunchArgs?: () => Promise<string[]> | string[],
  cwd?: string
): Promise<{
  userArgs: string[]
  kept: AcpKeptLaunch | undefined
  fullAccess: boolean
  allowUserOverrides: boolean
  buildArgs: (
    skill: { pluginDirs: readonly string[]; args?: readonly string[] } | null | undefined,
    instructions: { args?: readonly string[] } | null | undefined,
    additionalDirs?: readonly string[],
    model?: string
  ) => string[]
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
  const buildArgs = (
    skill: { pluginDirs: readonly string[]; args?: readonly string[] } | null | undefined,
    instructions: { args?: readonly string[] } | null | undefined,
    additionalDirs?: readonly string[],
    model?: string
  ): string[] => [
    ...spec.args({
      fullAccess,
      pluginDirs: skill?.pluginDirs ?? [],
      additionalDirs,
      model,
      userArgs
    }),
    ...userArgs,
    ...(skill?.args ?? []),
    ...(instructions?.args ?? [])
  ]
  return { userArgs, kept, fullAccess, allowUserOverrides, buildArgs }
}

/** The environment a launch's process gets; see `AcpLaunchSpec.sharedToolProcess`. */
export function acpProcessEnvironment(launch: {
  spec: AcpLaunchSpec
  env: Record<string, string>
  envToDelete: string[]
}): { env: Record<string, string>; envToDelete: string[] } {
  if (!launch.spec.sharedToolProcess) {
    return { env: launch.env, envToDelete: launch.envToDelete }
  }
  const stripped = withoutCallerIdentity(launch.env, launch.envToDelete)
  // A shared tool process serves multiple chats, so per-chat scratch dirs travel per session, never in process env.
  const caseInsensitive = process.platform === 'win32'
  const scratchKeys = new Set([NATIVE_CHAT_SCRATCH_DIR_ENV, LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV])
  const isScratchKey = (key: string) => scratchKeys.has(caseInsensitive ? key.toUpperCase() : key)
  return {
    env: Object.fromEntries(Object.entries(stripped.env).filter(([key]) => !isScratchKey(key))),
    envToDelete: [
      ...new Set([
        ...stripped.envToDelete,
        NATIVE_CHAT_SCRATCH_DIR_ENV,
        LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
      ])
    ]
  }
}
