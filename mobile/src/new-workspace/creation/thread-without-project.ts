import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import {
  THREAD_HOME_GROUP_PREFIX,
  THREAD_HOME_REQUEST
} from '../../../../src/shared/folder-workspaces/thread-home'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import { translate } from '../../i18n/mobile-i18n'
import { folderWorkspaceRemove } from '../../host-screen/host-screen-operations'
import type { HostProjectGroup } from '../../project-admission/use-host-project-groups'
import type { ProjectAdmissionHost } from '../../project-admission/use-project-admission-hosts'
import { isWriteUnconfirmed, sendRememberedWrite } from '../../transport/rpc/remembered-write'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import { draftGroup, type DraftGroup } from '../launcher/launcher-draft-project'
import { startLauncherThread, THREAD_NEEDS_NEWER_HOST } from '../launcher/start-launcher-thread'
import { folderWorkspaceCreateRun, type GroupWorkspaceCreateResult } from './group-workspace-create'
import { WORKTREE_CREATE_TIMEOUT_MS } from './workspace-create-timeout'

/** Shown as the update notice, which names the computer. */
export const NO_PROJECT_NEEDS_NEWER_HOST = 'no_project_needs_newer_host'

/** The same on every computer, so a draft keeps it when it moves. */
export const NO_PROJECT: DraftGroup = { key: `paired:${THREAD_HOME_REQUEST}`, name: 'No project' }
export const NO_PROJECT_DRAFT = draftGroup(NO_PROJECT)

export const isNoProject = (group: { key: string } | null | undefined) =>
  group?.key === NO_PROJECT.key

/** Picked like a project group: it decides the computer, and has no repo. */
export function noProjectGroup(host: ProjectAdmissionHost, name: string): HostProjectGroup {
  return {
    key: NO_PROJECT.key,
    host,
    group: {
      id: THREAD_HOME_REQUEST,
      name,
      parentPath: null,
      parentGroupId: null,
      createdFrom: 'thread-home',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 0,
      updatedAt: 0
    }
  }
}

const updateNeeded = () =>
  translate(
    'newWorkspace.launcher.updateForNoProject',
    'Update Orca on that computer to start without a project.'
  )

/** Makes the thread's own folder on the computer, then starts in it. */
export async function startThreadWithoutProject(args: {
  client: RpcClient
  hostId: string | undefined
  agent: TuiAgent | null
  prompt: string
  sessionOptions?: Readonly<Record<string, string>>
  hostSettings: unknown
  reconnectWaitMs?: number
}): Promise<GroupWorkspaceCreateResult> {
  const { client } = args
  let workspace: { id: string; name: string; projectGroupId?: unknown; folderPath?: unknown }
  try {
    const { reply } = await sendRememberedWrite(
      client,
      { method: folderWorkspaceCreateRun.operation.method, reconnectWaitMs: args.reconnectWaitMs },
      (host, clientWriteId) =>
        folderWorkspaceCreateRun.request(
          host,
          { projectGroupId: THREAD_HOME_REQUEST, agentLaunchMode: 'structured', clientWriteId },
          { timeoutMs: WORKTREE_CREATE_TIMEOUT_MS }
        )
    )
    workspace = folderWorkspaceCreateRun.interpret(reply).folderWorkspace
  } catch (error) {
    return {
      error: errorMessage(error),
      uncertain: isWriteUnconfirmed(error) || error instanceof RpcIncompatibleReplyError
    }
  }
  // Never start in the one folder older threads share.
  if (
    typeof workspace.projectGroupId !== 'string' ||
    !workspace.projectGroupId.startsWith(THREAD_HOME_GROUP_PREFIX) ||
    typeof workspace.folderPath !== 'string' ||
    workspace.folderPath.split(/[\\/]/).pop() !== workspace.id
  ) {
    return { error: updateNeeded(), uncertain: false }
  }
  const started = await startLauncherThread({
    ...args,
    worktreeId: folderWorkspaceKey(workspace.id),
    // The host calls each one "New thread", so several would look the same.
    name: (args.agent && args.prompt.trim().split('\n')[0]) || workspace.name
  })
  if (started.kind === 'failed') {
    if (!started.uncertain) {
      await folderWorkspaceRemove
        .request(client, { folderWorkspaceId: workspace.id })
        .catch(() => undefined)
    }
    return {
      error: started.message === THREAD_NEEDS_NEWER_HOST ? updateNeeded() : started.message,
      uncertain: started.uncertain
    }
  }
  const { worktreeId, name, warning } = started.thread
  return {
    worktreeId,
    name,
    ...(warning ? { warning } : {}),
    ...(args.agent && args.prompt.trim() && !started.promptSent
      ? { promptUnconfirmed: true as const }
      : {})
  }
}
