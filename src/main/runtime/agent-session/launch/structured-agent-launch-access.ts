import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { processEnvWithoutAgentSession } from '../../../../shared/agent-launch/startup/parent-agent-session-env'
import type { StructuredAgentLaunchSources } from './structured-agent-launch-composition'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { SealedStructuredSessionChild } from '../environment/structured-session-child-env'
import { nativeLaunchAccountConfiguration } from '../../../agent-launch/access/native-launch-account-config'
import {
  CLAUDE_ACCESS_ENV_KEYS,
  CODEX_ACCESS_ENV_KEYS
} from '../../../agent-launch/access/project-agent-access-environment'
import { buildClaudeChildProcessEnv } from '../../../claude/child-process/claude-child-process-environment'
import {
  withClaudeConfigDirEnv,
  withoutInheritedClaudeConfigDir
} from '../../../claude/structured/launch/claude-config-dir-pin'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'

type LaunchChild = Pick<SealedStructuredSessionChild, 'env' | 'envToDelete'>

function verificationEnvironment(provider: string, child: LaunchChild, launch: unknown) {
  if (provider === 'claude') {
    // Match the account pin and inherited credential scrub used by the Claude transport.
    const env =
      isRecord(launch) && typeof launch.claudeConfigDir === 'string'
        ? withClaudeConfigDirEnv(child.env, launch.claudeConfigDir)
        : child.env
    return buildClaudeChildProcessEnv(env, {
      inheritedEnv: withoutInheritedClaudeConfigDir(process.env),
      envToDelete: child.envToDelete
    })
  }
  if (provider === 'codex') {
    const env = resolveProviderChildEnv(child, processEnvWithoutAgentSession())
    return Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
  }
  return child.env
}

/** Prevent late inheritance without copying the host's environment into the launch or pool. */
function pinAccountEnvironment(
  provider: string,
  child: LaunchChild,
  checked: Record<string, string>
): LaunchChild {
  const auth = provider === 'claude' ? CLAUDE_ACCESS_ENV_KEYS : CODEX_ACCESS_ENV_KEYS
  const homes = ['HOME', 'USERPROFILE', provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']
  const envToDelete = new Set(child.envToDelete)
  const env = Object.fromEntries(
    Object.keys(child.env)
      .filter((key) => Object.hasOwn(checked, key))
      .map((key) => [key, checked[key]])
  )
  for (const key of auth) {
    if (readEnvironmentVariable(env, key) === undefined) {
      envToDelete.add(key)
    }
  }
  for (const key of homes) {
    const value = readEnvironmentVariable(checked, key)
    if (value === undefined) {
      envToDelete.add(key)
    } else if (readEnvironmentVariable(env, key) === undefined) {
      env[key] = value
    }
  }
  if (provider === 'claude' && process.platform === 'win32') {
    // The SDK can fall back to the parent secure store even when the launch omitted it.
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR =
      readEnvironmentVariable(checked, 'CLAUDE_CONFIG_DIR') ?? ''
    envToDelete.delete('CLAUDE_SECURESTORAGE_CONFIG_DIR')
  }
  return { env, envToDelete: [...envToDelete] }
}

export async function verifiedStructuredLaunchAccess(
  sources: Pick<StructuredAgentLaunchSources, 'verifyLaunchAccess'>,
  record: AgentSessionRecord,
  cwd: string,
  child: LaunchChild,
  launch: unknown
) {
  if (!sources.verifyLaunchAccess) {
    return { env: child.env, envToDelete: child.envToDelete }
  }
  const env = verificationEnvironment(record.provider, child, launch)
  const configuration = nativeLaunchAccountConfiguration(record.provider, launch)
  const access = await sources.verifyLaunchAccess(record, cwd, env, configuration)
  const verified = access.enforceAccountAccess
    ? pinAccountEnvironment(record.provider, child, env)
    : child
  return {
    env: verified.env,
    envToDelete: verified.envToDelete,
    accessAccountId: access.accountId,
    enforceAccountAccess: access.enforceAccountAccess,
    retainedAccessAccountId:
      record.launchedAccount?.fence === record.lastRunPlacement?.fence
        ? (record.launchedAccount?.accessAccountId ?? null)
        : null
  }
}
