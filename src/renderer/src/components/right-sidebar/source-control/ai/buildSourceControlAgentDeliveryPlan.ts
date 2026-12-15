import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import {
  checkSourceControlAgentActionLaunch,
  type SourceControlLaunchHost
} from '@/lib/source-control/ai/source-control-agent-action-launch-check'
import {
  resolveAgentLaunchExecutionContext,
  resolveExecutionHostLaunch,
  resolveRepoExecutionHostLaunch
} from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { useAppStore } from '@/store/index'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { SourceControlAgentActionDeliveryPlanState } from './SourceControlAgentActionDialogForm'
import { buildSourceControlAgentConnectionErrorPlan } from './source-control-agent-action-dialog-support'

type BuildSourceControlAgentDeliveryPlanArgs = {
  agentLaunchPreferences?: AgentLaunchPreferences
  selectedAgent: TuiAgent | null
  commandInput: string
  agentArgs?: string | undefined
  detectedAgents: TuiAgent[]
  connectionUnavailable: boolean
  worktreeId?: string | null
  repoId?: string | null
  launchPlatform?: NodeJS.Platform
<<<<<<< HEAD
  /** SSH uses the plain topo shim; validate the command that host will run. */
  isRemote?: boolean
=======
}

/** Null when the execution host's facts are withheld: the launch path reports that and can still route to native chat. */
function resolveSourceControlLaunchHost(
  store: ReturnType<typeof useAppStore.getState>,
  worktreeId: string | null | undefined,
  repoId: string | null | undefined,
  launchPlatform: NodeJS.Platform | undefined
): SourceControlLaunchHost | null {
  if (worktreeId) {
    const context = resolveAgentLaunchExecutionContext(store, { worktreeId, launchPlatform })
    return 'unavailable' in context
      ? null
      : {
          platform: context.resolvedLaunchPlatform,
          isRemote: context.isRemote,
          shell: context.queuedShell
        }
  }
  const repo = selectRepoByIdForActiveWorkspace(store, repoId ?? null)
  // Without a workspace or repo, the agent runs on this client.
  const launch = repo
    ? resolveRepoExecutionHostLaunch(store, repo, launchPlatform).launch
    : resolveExecutionHostLaunch(
        { kind: 'known', platform: CLIENT_PLATFORM, hostKind: 'local' },
        {
          launchPlatform,
          workspacePath: null,
          terminalWindowsShell: store.settings?.terminalWindowsShell
        }
      )
  return 'unavailable' in launch
    ? null
    : { platform: launch.host.platform, isRemote: launch.isRemote, shell: launch.shell }
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
}

export function buildSourceControlAgentDeliveryPlan({
  agentLaunchPreferences,
  selectedAgent,
  commandInput,
  agentArgs,
  detectedAgents,
  connectionUnavailable,
  worktreeId,
  repoId,
  launchPlatform
}: BuildSourceControlAgentDeliveryPlanArgs): SourceControlAgentActionDeliveryPlanState {
  if (connectionUnavailable) {
    return buildSourceControlAgentConnectionErrorPlan()
  }
  const store = useAppStore.getState()
  const { settings } = store
  const result = checkSourceControlAgentActionLaunch({
    agent: selectedAgent,
    commandInput,
    agentArgs,
    detectedAgents,
    disabledAgents: (agentLaunchPreferences ?? settings)?.disabledTuiAgents,
    cmdOverrides: settings?.agentCmdOverrides,
    launchHost: resolveSourceControlLaunchHost(store, worktreeId, repoId, launchPlatform)
  })
  return result.ok ? { status: 'idle' } : { status: 'error', error: result.error }
}
