import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { noteAgyVersion } from '../../antigravity/accounts/agy-account-selection'
import { isManagedAgentCommand } from '../../managed-agent-cli/managed-agent-cli-registry'
import { isFallbackLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { AgentCliInstallationError } from '../../native-chat/agent-launch/agent-cli-installation-error'
import type { StructuredAgentResolutionOperation } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  keptRunningProviderRelayPid,
  settleListedEndedProviderRelay
} from '../../provider-relay/app-provider-relays'
import {
  checkAgentCliVersion,
  type AgentCliVersionCheck,
  type AgentCliVersionReader
} from '../../agent-launch/preflight/agent-cli-version-probe'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { resolveAcpPermissionModeSpec } from './acp-launch-permission-modes'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import { noteAcpForkVersion } from '../capabilities/acp-fork-support'

/** Chats whose last launch skipped its check for a kept agent; a fresh spawn instead must not. */
const skippedForKept = new Set<string>()

export function takeAcpKeptVersionSkip(chat: string): boolean {
  return skippedForKept.delete(chat)
}

export async function checkAcpLaunchVersion(
  spec: AcpLaunchSpec,
  launch: Pick<AcpStructuredLaunch, 'command' | 'prefixArgs' | 'cwd' | 'env'> & {
    operation?: StructuredAgentResolutionOperation
    /** The chat launching; one whose agent the terminal host kept starts no program to check. */
    chat?: string
    mayMarkPrivateLoginReady?: boolean
  },
  wantVersion: boolean,
  read?: AgentCliVersionReader
): Promise<AgentCliVersionCheck> {
  if (launch.chat !== undefined) {
    if (keptRunningProviderRelayPid(launch.chat) !== null) {
      skippedForKept.add(launch.chat)
      return { status: 'unknown', version: null }
    }
    await settleListedEndedProviderRelay(launch.chat)
  }
  // A launch that skipped and then stopped before spawning left its mark; this one checks.
  if (launch.chat !== undefined) {
    skippedForKept.delete(launch.chat)
  }
  if (!spec.minimumVersions && !wantVersion) {
    noteAcpForkVersion(spec.agent, null)
    return { status: 'unknown', version: null }
  }
  const result = await checkAgentCliVersion(
    {
      agent: spec.agent,
      program: launch.command,
      prefixArgs: [...launch.prefixArgs, ...(spec.versionArgs ?? [])],
      cwd: (await spec.processCwd?.({ cwd: launch.cwd, env: launch.env })) ?? launch.cwd,
      env: launch.env,
      operation: launch.operation
    },
    spec.minimumVersions ?? [],
    read
  )
  noteAcpForkVersion(spec.agent, result.version)
  // On Orca's copy, mark private logins ready only when the reading that chose it captured the login shell.
  const mayMark =
    launch.mayMarkPrivateLoginReady ??
    (!isManagedAgentCommand('antigravity', launch.command) ||
      !isFallbackLoginShellEnvironment(launch.env))
  if (spec.agent === 'antigravity' && mayMark) {
    noteAgyVersion(result.version)
  }
  return result
}

/** Checks minimum CLI version and narrows `permissionModeConfig` for older supported CLIs. */
export async function resolveAcpVersionedSpec(
  invocation: Pick<
    AcpStructuredLaunch,
    'spec' | 'command' | 'prefixArgs' | 'env' | 'version' | 'kept'
  > & { mayMarkPrivateLoginReady?: boolean },
  basis: {
    permissionMode?: AgentChatPermissionChoice
    readOnly: unknown
    toolFree: boolean
  },
  context: { cwd: string; chat: string; wantVersion: boolean },
  read?: AgentCliVersionReader
): Promise<{
  probedVersion: string | null
  launchedVersion: string | null
  spec: AcpLaunchSpec
}> {
  const { spec } = invocation
  const checked =
    invocation.kept === 'only'
      ? { status: 'unknown' as const, version: null }
      : await checkAcpLaunchVersion(
          spec,
          {
            command: invocation.command,
            prefixArgs: invocation.prefixArgs,
            cwd: context.cwd,
            env: invocation.env,
            chat: context.chat,
            mayMarkPrivateLoginReady: invocation.mayMarkPrivateLoginReady
          },
          context.wantVersion || spec.permissionModeConfig?.minimumVersion !== undefined,
          read
        )
  if (checked.status === 'tooOld' && isTuiAgent(spec.agent)) {
    throw AgentCliInstallationError.tooOld(spec.agent, checked)
  }
  const launchedVersion = invocation.version ?? checked.version
  return {
    probedVersion: checked.version,
    launchedVersion,
    spec: resolveAcpPermissionModeSpec(
      spec,
      launchedVersion,
      basis.permissionMode,
      !basis.readOnly && !basis.toolFree
    )
  }
}
