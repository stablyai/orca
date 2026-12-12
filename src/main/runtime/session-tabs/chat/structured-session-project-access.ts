import { OrcaRuntimeWithStructuredSessionCliWriterHost } from './structured-session-cli-writer-host'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  assertProjectAgentAccess,
  assertProjectAgentAllowed,
  verifiedLaunchAccount,
  checkProjectAgentAccess
} from '../../../agent-launch/access/project-agent-access'
import { hasAgentAccessRules } from '../../../../shared/agent-accounts/access/agent-access-policy'
import type {
  VerifiedAgentLaunchAccess,
  AgentLaunchAccessConfiguration
} from '../../../../shared/agent-accounts/access/agent-access-policy'

export abstract class OrcaRuntimeWithStructuredSessionProjectAccess extends OrcaRuntimeWithStructuredSessionCliWriterHost {
  assertStructuredAgentAccess(record: AgentSessionRecord): Promise<void> | undefined {
    if (!hasAgentAccessRules(this.requireStore().getSettings().agentAccessPolicy)) {
      return
    }
    return this.checkStructuredAgentAccess(record)
  }

  private async checkStructuredAgentAccess(record: AgentSessionRecord): Promise<void> {
    const workspaceId = record.location?.workspaceId ?? ''
    const cwd =
      record.launchDirectory ??
      (workspaceId ? (await this.resolveRuntimeFileTarget(workspaceId)).worktree.path : undefined)
    const launched = record.launchedAccount
    await assertProjectAgentAccess({
      store: this.requireStore(),
      workspaceId,
      cwd,
      agent: record.provider,
      identity: {
        accountId:
          launched?.fence === record.lease.runtimeFence ? (launched.accessAccountId ?? null) : null
      }
    })
  }

  async verifyStructuredAgentLaunchAccess(
    record: AgentSessionRecord,
    cwd: string,
    env: Record<string, string>,
    configuration?: AgentLaunchAccessConfiguration
  ): Promise<VerifiedAgentLaunchAccess> {
    const accountId =
      (await verifiedLaunchAccount(
        this.requireStore(),
        record.provider,
        env,
        cwd,
        configuration?.args,
        configuration?.settings
      )) ?? null
    const enforceAccountAccess = await assertChatAgentAccess({
      store: this.requireStore(),
      workspaceId: record.location?.workspaceId,
      cwd,
      agent: record.provider,
      env,
      identity: { accountId }
    })
    return { accountId, enforceAccountAccess }
  }
}

export async function assertChatAgentAccess(
  input: Parameters<typeof assertProjectAgentAccess>[0],
  agentsOnly = false
): Promise<boolean> {
  try {
    if (agentsOnly) {
      await assertProjectAgentAllowed(input)
      return false
    }
    return await checkProjectAgentAccess(input)
  } catch (error) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'projectAgentAccessDenied' },
      error instanceof Error
        ? error.message
        : 'The project agent access policy could not be verified.'
    )
  }
}
