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
import type { Repo } from '#shared/repository/repo-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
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
  repo?: Repo | null
  launchPlatform?: NodeJS.Platform
}

/** Null when the execution host's facts are withheld: the launch path reports that and can still route to native chat. */
function resolveSourceControlLaunchHost(
  store: ReturnType<typeof useAppStore.getState>,
  worktreeId: string | null | undefined,
  repo: Repo | null | undefined,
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
}

export function buildSourceControlAgentDeliveryPlan({
  agentLaunchPreferences,
  selectedAgent,
  commandInput,
  agentArgs,
  detectedAgents,
  connectionUnavailable,
  worktreeId,
  repo,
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
    launchHost: resolveSourceControlLaunchHost(store, worktreeId, repo, launchPlatform)
  })
  return result.ok ? { status: 'idle' } : { status: 'error', error: result.error }
}
