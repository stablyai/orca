import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { resolveAgentStartupPlanInputs } from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import type { AgentPermissionScopeTarget } from '#shared/agent-launch/permissions/agent-permission-scopes'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { buildAgentStartupPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import {
  planAgentSessionLaunch,
  adoptAgentSessionLaunchVerdict,
  type AgentSessionLaunchPlan
} from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { imageSendAttachments } from '@/lib/agent-session/launch/prompt/launch-prompt-images'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveNewTabWindowsShell } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { resolveExecutionHostAgentStartupShell } from '@/runtime/hosts/platform/execution-host-facts'
import {
  buildFolderWorkspaceLinkedStartupPlan,
  getFolderWorkspaceAgentLaunchFact,
  getNewFolderWorkspaceProjectRuntime,
  resolveFolderWorkspaceLaunchDraft
} from './folder-workspace-agent-startup'
import { translate } from '@/i18n/i18n'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'

type AgentStartupPlan = NonNullable<ReturnType<typeof buildAgentStartupPlan>>

export type FolderWorkspaceLaunchPlan = {
  agentArgs: SubmitFolderWorkspaceCreateParams['agentArgs']
  sessionOptions: SubmitFolderWorkspaceCreateParams['sessionOptions']
  /** The terminal command, when this window can build one. */
  startupPlan: AgentStartupPlan | null
  /** Text left unsent in the agent's prompt; null sends the note. */
  draftPrompt: string | null
  /** Set when the agent opens as a chat instead of in a terminal. */
  chatPlan: AgentSessionLaunchPlan | null
  /** The paired host starts the agent's terminal while creating the workspace. */
  hostStartsTerminal: boolean
}

/** Decides how the chosen agent starts in the new folder; throws when it cannot. */
export async function planFolderWorkspaceLaunch(
  params: SubmitFolderWorkspaceCreateParams
): Promise<FolderWorkspaceLaunchPlan> {
  const { projectGroup, quickAgent, note, linkedWorkItem, launchChoice, launchInputs } = params
  const runtimeEnvironmentId = params.runtimeEnvironmentId ?? null
  const legacyInputs = params.legacyLaunchInputs ?? launchInputs
  const agentArgs = legacyInputs ? legacyInputs.agentArgs : params.agentArgs
  const sessionOptions = launchInputs ? launchInputs.sessionOptions : params.sessionOptions
  const chatSessionOptions = launchInputs
    ? launchInputs.chatSessionOptions
    : params.chatSessionOptions
  const projectRuntime = getNewFolderWorkspaceProjectRuntime(useAppStore.getState(), projectGroup)
  const launchHost = getFolderWorkspaceAgentLaunchFact(
    useAppStore.getState(),
    readRuntimeStatuses(),
    projectGroup,
    projectRuntime
  )
  const shell = resolveExecutionHostAgentStartupShell(
    launchHost,
    resolveNewTabWindowsShell(params.terminalWindowsShell, projectGroup.parentPath, projectRuntime)
  )
  const startupPlan = await buildTerminalStartupPlan(params, launchHost, shell, {
    agentArgs,
    sessionOptions
  })
  // Argv prefill embeds the draft in launchCommand, so draftPrompt alone cannot detect it.
  const draftPrompt =
    quickAgent && linkedWorkItem ? resolveFolderWorkspaceLaunchDraft(linkedWorkItem, note) : null
  const launchRequest = quickAgent
    ? {
        requestId: createBrowserUuid(),
        agent: quickAgent,
        ...(sessionOptions ? { launchOptions: sessionOptions } : {}),
        ...(chatSessionOptions !== undefined ? { chatLaunchOptions: chatSessionOptions } : {}),
        workspace: {
          kind: 'folder' as const,
          runtimeEnvironmentId,
          executionHostId: getRepoExecutionHostId(projectGroup)
        },
        prompt: draftPrompt ?? note,
        ...(params.promptImages?.length
          ? { promptAttachments: imageSendAttachments(params.promptImages) }
          : {}),
        promptDelivery: draftPrompt ? ('draft' as const) : ('auto-submit' as const)
      }
    : null
  // Creation retains its chosen route, but admission after materialization may fall back.
  const plan = launchRequest
    ? launchChoice
      ? adoptAgentSessionLaunchVerdict({ ...launchChoice, ...launchRequest })
      : planAgentSessionLaunch(useAppStore.getState(), launchRequest)
    : null
  const chatPlan = plan?.route === 'structured-native-chat' ? plan : null
  const hostStartsTerminal =
    params.setupSupported === true &&
    Boolean(runtimeEnvironmentId) &&
    Boolean(quickAgent) &&
    !chatPlan
  if (quickAgent && !hostStartsTerminal && launchHost.kind === 'withheld') {
    throw new Error(launchHost.reason)
  }
  if (quickAgent && !chatPlan && !hostStartsTerminal && !startupPlan) {
    throw new Error(
      translate(
        'agentPicker.workspaceStartupFailed',
        'Could not start {{agent}}. Check Arguments in this setup and try again.',
        { agent: getAgentLabel(quickAgent) }
      )
    )
  }
  if (startupPlan && !startupPlan.launchToken) {
    startupPlan.launchToken = createBrowserUuid()
  }
  return { agentArgs, sessionOptions, startupPlan, draftPrompt, chatPlan, hostStartsTerminal }
}

async function buildTerminalStartupPlan(
  params: SubmitFolderWorkspaceCreateParams,
  launchHost: ReturnType<typeof getFolderWorkspaceAgentLaunchFact>,
  shell: ReturnType<typeof resolveExecutionHostAgentStartupShell>,
  { agentArgs, sessionOptions }: Pick<FolderWorkspaceLaunchPlan, 'agentArgs' | 'sessionOptions'>
): Promise<AgentStartupPlan | null> {
  const { projectGroup, quickAgent, settings, linkedWorkItem, note, agentCmdOverrides, agentEnv } =
    params
  const preferences =
    quickAgent && settings
      ? await ensureAgentLaunchPreferences(useAppStore.getState(), {
          kind: 'folder',
          runtimeEnvironmentId: params.runtimeEnvironmentId ?? null,
          executionHostId: getRepoExecutionHostId(projectGroup)
        })
      : undefined
  if (!quickAgent || launchHost.kind !== 'known' || !launchHost.platform) {
    return null
  }
  const target = {
    platform: launchHost.platform,
    shell,
    // SSH folders use the plain orca relay shim; keep the Linux-only local executable rename out of remote launches.
    isRemote: Boolean(projectGroup.connectionId)
  }
  const effectiveSettings = settings
    ? {
        ...settings,
        agentLaunchChoices: params.launchInputs
          ? {}
          : (preferences?.agentLaunchChoices ?? settings.agentLaunchChoices)
      }
    : settings
  const folderCwd = projectGroup.parentPath?.trim()
  const permissionScope: AgentPermissionScopeTarget | null = folderCwd ? { cwd: folderCwd } : null
  if (linkedWorkItem) {
    return buildFolderWorkspaceLinkedStartupPlan({
      agent: quickAgent,
      settings: effectiveSettings,
      linkedWorkItem,
      note,
      agentCmdOverrides,
      agentArgs,
      sessionOptions,
      agentEnv,
      permissionScope,
      ...target
    })
  }
  return buildAgentStartupPlan({
    ...resolveAgentStartupPlanInputs({
      agent: quickAgent,
      settings: effectiveSettings ?? { agentCmdOverrides },
      agentArgs: settings ? agentArgs : (agentArgs ?? null),
      sessionOptions,
      permissionScope,
      ...target
    }),
    ...(agentEnv ? { agentEnv } : {}),
    prompt: note,
    allowEmptyPromptLaunch: true
  })
}
