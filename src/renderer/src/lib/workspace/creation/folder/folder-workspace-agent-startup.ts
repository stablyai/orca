import {
  resolveAgentStartupPlanInputs,
  type AgentStartupSettings
} from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import type { AgentPermissionScopeTarget } from '#shared/agent-launch/permissions/agent-permission-scopes'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { createDraftOverlay } from '@/store/status-transaction/draft-overlay'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { resolveRepoExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import type { ExecutionHostPlatformFact } from '@/runtime/hosts/platform/execution-host-platform-fact'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveQuickCreateLinkedWorkItemPrompt } from '@/lib/work-items/linked-work-item-context'
import {
  buildAgentDraftLaunchPlan,
  buildAgentStartupPlan,
  type AgentStartupPlan
} from '#shared/agent-launch/startup/tui-agent-startup'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'

/** OS of the host that owns a folder group; its agents are quoted for that host's shell. */
export function getFolderWorkspaceAgentLaunchFact(
  state: Pick<AppState, 'sshConnectionStates' | 'sshStateByEnvironment'>,
  statuses: RuntimeStatuses,
  projectGroup: Pick<ProjectGroup, 'connectionId' | 'executionHostId' | 'parentPath'>,
  projectRuntime?: ProjectExecutionRuntimeResolution
): ExecutionHostPlatformFact {
  return resolveRepoExecutionHostPlatform(
    state,
    statuses,
    {
      connectionId: projectGroup.connectionId,
      executionHostId: projectGroup.executionHostId,
      path: projectGroup.parentPath?.trim() ?? ''
    },
    () => projectRuntime
  )
}

/** The runtime the group's next folder workspace will use, by the rule its tab follows once it exists. */
export function getNewFolderWorkspaceProjectRuntime(
  store: AppState,
  projectGroup: ProjectGroup
): ProjectExecutionRuntimeResolution | undefined {
  const workspace: FolderWorkspace = {
    id: createNonSecureContextUuid(),
    projectGroupId: projectGroup.id,
    name: '',
    folderPath: projectGroup.parentPath?.trim() ?? '',
    connectionId: projectGroup.connectionId,
    executionHostId: getRepoExecutionHostId(projectGroup),
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
  return getLocalProjectExecutionRuntimeContext(
    createDraftOverlay(store, { folderWorkspaces: [workspace] }),
    folderWorkspaceKey(workspace.id),
    CLIENT_PLATFORM
  )
}

export function resolveFolderWorkspaceLaunchDraft(
  linkedWorkItem: LinkedWorkItemSummary,
  note: string
): string | null {
  const { prompt, draftPrompt } = resolveQuickCreateLinkedWorkItemPrompt(linkedWorkItem, note)
  return (draftPrompt ?? prompt.trim()) || null
}

export function buildFolderWorkspaceLinkedStartupPlan(args: {
  agent: TuiAgent
  settings?: AgentStartupSettings
  linkedWorkItem: LinkedWorkItemSummary
  note: string
  agentCmdOverrides: Record<string, string> | undefined
  agentArgs?: string | null
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  sessionOptionsOverrideAgentArgs?: boolean
  agentEnv?: Record<string, string>
  permissionScope?: AgentPermissionScopeTarget | null
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  isRemote: boolean
}): AgentStartupPlan | null {
  const inputs = resolveAgentStartupPlanInputs({
    agent: args.agent,
    settings: args.settings ?? { agentCmdOverrides: args.agentCmdOverrides },
    agentArgs: args.settings ? args.agentArgs : (args.agentArgs ?? null),
    sessionOptions: args.sessionOptions,
    permissionScope: args.permissionScope,
    platform: args.platform,
    shell: args.shell,
    isRemote: args.isRemote
  })
  if (args.agentEnv) {
    inputs.agentEnv = args.agentEnv
  }
  const linkedDraftPrompt = resolveFolderWorkspaceLaunchDraft(args.linkedWorkItem, args.note)
  const draftLaunchPlan = linkedDraftPrompt
    ? buildAgentDraftLaunchPlan({
        ...inputs,
        draft: linkedDraftPrompt
      })
    : null
  if (draftLaunchPlan) {
    return {
      agent: draftLaunchPlan.agent,
      launchCommand: draftLaunchPlan.launchCommand,
      expectedProcess: draftLaunchPlan.expectedProcess,
      followupPrompt: null,
      launchConfig: draftLaunchPlan.launchConfig,
      ...(draftLaunchPlan.sessionOptions ? { sessionOptions: draftLaunchPlan.sessionOptions } : {}),
      ...(draftLaunchPlan.startupCommandDelivery
        ? { startupCommandDelivery: draftLaunchPlan.startupCommandDelivery }
        : {}),
      ...(draftLaunchPlan.env ? { env: draftLaunchPlan.env } : {})
    }
  }

  const startupPlan = buildAgentStartupPlan({
    ...inputs,
    prompt: '',
    allowEmptyPromptLaunch: true
  })
  if (startupPlan && linkedDraftPrompt) {
    startupPlan.draftPrompt = linkedDraftPrompt
  }
  return startupPlan
}
