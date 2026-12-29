// A project group's folder workspace from New workspace: agent.launch when an agent starts in it, else
// folderWorkspace.create. Never resent: each create makes a new workspace, so a lost reply is reported, not retried.
import * as z from 'zod'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import { translate } from '../../i18n/mobile-i18n'
import { readAgentLaunchCreateOutcome } from '../../session/agent-launch/agent-launch-request'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { agentLaunchRun } from './mobile-workspace-create-operations'
import { WORKTREE_CREATE_TIMEOUT_MS } from './workspace-create-timeout'

export const folderWorkspaceCreateRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.create',
    method: 'folderWorkspace.create',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'created-folder-workspace',
      z.looseObject({
        folderWorkspace: z.looseObject({ id: z.string().min(1), name: z.string() }),
        warning: z.string().optional(),
        setupTrustMismatch: z.unknown().optional()
      })
    )
  })
)

export type GroupWorkspaceCreateResult =
  | {
      worktreeId: string
      name: string
      warning?: string
      structuredTabId?: string
      promptNotSent?: true
      promptUnconfirmed?: true
    }
  | { error: string; uncertain: boolean }

function setupSkippedNotice(): string {
  return translate(
    'newWorkspace.groupSetupSkipped',
    'Setup didn’t run because this group’s setup isn’t approved on that computer yet.'
  )
}

export async function createGroupWorkspace(args: {
  client: RpcClient
  projectGroupId: string
  /** Empty: the host names it "<group> workspace", as the desktop does. */
  name: string
  agent: TuiAgent | null
  /** The agent's first message. */
  prompt?: string
  sessionOptions?: Readonly<Record<string, string>>
  nativeChatDefault?: boolean
}): Promise<GroupWorkspaceCreateResult> {
  const create = { projectGroupId: args.projectGroupId, ...(args.name ? { name: args.name } : {}) }
  try {
    if (args.agent) {
      const reply = agentLaunchRun.interpret(
        await agentLaunchRun.request(
          args.client,
          {
            agent: args.agent,
            target: { kind: 'create-folder-workspace', create },
            ...(args.prompt ? { prompt: { text: args.prompt, delivery: 'submit' } } : {}),
            ...(args.sessionOptions ? { sessionOptions: { ...args.sessionOptions } } : {}),
            ...(args.nativeChatDefault !== undefined
              ? { nativeChatDefault: args.nativeChatDefault }
              : {})
          },
          { timeoutMs: WORKTREE_CREATE_TIMEOUT_MS }
        )
      )
      const outcome = readAgentLaunchCreateOutcome(reply, Boolean(args.prompt))
      if (!outcome) {
        return {
          error: translate(
            'newWorkspace.groupCreateUnconfirmed',
            'The computer didn’t say which workspace it made. Check your workspaces before creating another.'
          ),
          uncertain: true
        }
      }
      return { name: args.name, ...outcome }
    }
    const created = folderWorkspaceCreateRun.interpret(
      await folderWorkspaceCreateRun.request(args.client, create, {
        timeoutMs: WORKTREE_CREATE_TIMEOUT_MS
      })
    )
    const warning = [created.warning, created.setupTrustMismatch ? setupSkippedNotice() : '']
      .filter(Boolean)
      .join(' ')
    return {
      worktreeId: folderWorkspaceKey(created.folderWorkspace.id),
      name: created.folderWorkspace.name,
      ...(warning ? { warning } : {})
    }
  } catch (error) {
    return {
      error: errorMessage(error),
      uncertain: isRpcDeliveryUnknown(error) || error instanceof RpcIncompatibleReplyError
    }
  }
}
