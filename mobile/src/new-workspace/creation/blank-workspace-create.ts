import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createWorktreeWithNameRetry,
  type WorktreeCreateParent,
  type WorktreeCreateResult
} from './worktree-create-retry'
import type { WorktreeCreateAgentLaunch } from '../../session/agent-launch/agent-launch-request'
import type { WorktreeCreateIdempotencyProbe } from './worktree-create-idempotency-policy'
import {
  type RepoChoices,
  startupAgentCreateFields,
  type WorkspaceCreateParams
} from './workspace-create-params'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../src/shared/worktree/create-types'

export async function createBlankWorkspace(args: {
  client: RpcClient
  repoId: string
  baseName: string
  createdWithAgentId: TuiAgent | undefined
  /** The agent's first message. */
  prompt?: string
  sessionOptions?: WorktreeCreateAgentLaunch['sessionOptions']
  nativeChatDefault?: boolean
  comment: string | undefined
  setupDecision: WorkspaceCreateSetupDecision
  approvedSetupHash?: string
  // Only generated creature names may be permanently retired by the host.
  nameWasGenerated: boolean
  worktreeCreateIdempotency: WorktreeCreateIdempotencyProbe
  agentLaunchSupported: WorktreeCreateAgentLaunch['supported']
  repoChoices?: RepoChoices
  parent?: WorktreeCreateParent
  startId?: string
}): Promise<WorktreeCreateResult> {
  const agentLaunch: WorktreeCreateAgentLaunch | undefined = args.createdWithAgentId
    ? {
        agent: args.createdWithAgentId,
        supported: args.agentLaunchSupported,
        ...(args.prompt ? { prompt: { text: args.prompt, delivery: 'submit' as const } } : {}),
        ...(args.sessionOptions ? { sessionOptions: args.sessionOptions } : {}),
        nativeChatDefault: args.nativeChatDefault
      }
    : undefined
  return createWorktreeWithNameRetry({
    client: args.client,
    baseName: args.baseName,
    nameWasGenerated: args.nameWasGenerated,
    repoChoices: args.repoChoices,
    parent: args.parent,
    startId: args.startId,
    approvedSetupHash: args.approvedSetupHash,
    worktreeCreateIdempotency: args.worktreeCreateIdempotency,
    ...(agentLaunch ? { agentLaunch } : {}),
    buildParams: (name) => {
      const params: WorkspaceCreateParams = {
        repo: `id:${args.repoId}`,
        setupDecision: args.setupDecision,
        name,
        ...(args.nameWasGenerated
          ? { displayNameKind: 'generated' as const }
          : { displayName: args.baseName, displayNameKind: 'user' as const }),
        ...(args.nameWasGenerated ? { nameWasGenerated: true } : {}),
        ...startupAgentCreateFields(args.createdWithAgentId)
      }
      if (args.comment) {
        params.comment = args.comment
      }
      return params
    }
  })
}
