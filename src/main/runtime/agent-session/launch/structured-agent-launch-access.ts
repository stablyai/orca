import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { processEnvWithoutAgentSession } from '../../../../shared/agent-launch/startup/parent-agent-session-env'
import type { StructuredAgentLaunchSources } from './structured-agent-launch-composition'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { SealedStructuredSessionChild } from '../environment/structured-session-child-env'
import { nativeLaunchAccountConfiguration } from '../../../agent-launch/access/native-launch-account-config'

export async function verifiedStructuredLaunchAccess(
  sources: Pick<StructuredAgentLaunchSources, 'verifyLaunchAccess'>,
  record: AgentSessionRecord,
  cwd: string,
  child: Pick<SealedStructuredSessionChild, 'env' | 'envToDelete'>,
  launch: unknown
) {
  if (!sources.verifyLaunchAccess) {
    return { env: child.env }
  }
  const env =
    record.provider === 'claude' || record.provider === 'codex'
      ? Object.fromEntries(
          Object.entries(resolveProviderChildEnv(child, processEnvWithoutAgentSession())).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        )
      : child.env
  const configuration = nativeLaunchAccountConfiguration(record.provider, launch)
  const access = await sources.verifyLaunchAccess(record, cwd, env, configuration)
  return {
    env,
    accessAccountId: access.accountId,
    enforceAccountAccess: access.enforceAccountAccess,
    retainedAccessAccountId:
      record.launchedAccount?.fence === record.lastRunPlacement?.fence
        ? (record.launchedAccount?.accessAccountId ?? null)
        : null
  }
}
