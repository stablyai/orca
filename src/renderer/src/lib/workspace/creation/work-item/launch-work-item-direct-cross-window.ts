import { agentLaunchCommandErrorMessage } from '@/lib/workspace/creation/work-item/launch-work-item-direct-messages'
import type { DirectWorkItemAgentLaunchPreparation } from '@/lib/workspace/creation/work-item/launch-work-item-direct-route-preparation'
import type { LaunchWorkItemDirectArgs } from '@/lib/workspace/creation/work-item/launch-work-item-direct-types'
import {
  dispatchCreatedWorkspaceAgentLaunch,
  type CreatedWorkspaceOtherOwner
} from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import type { CreateWorktreeResult } from '../../../../../../shared/worktree/create-types'

export async function dispatchWorkItemDirectInOwnerWindow(args: {
  readonly requestId: string
  readonly launchArgs: LaunchWorkItemDirectArgs
  readonly target: CreatedWorkspaceOtherOwner
  readonly result: Pick<CreateWorktreeResult, 'setup' | 'defaultTabs'>
  readonly launchPreparation: DirectWorkItemAgentLaunchPreparation
  readonly draftContent: string
  readonly promptDelivery: 'draft' | 'submit-after-ready'
  readonly isEnvironmentTarget: boolean
  readonly reportFailure: (message: string) => false
}): Promise<boolean> {
  const { launchPreparation, launchArgs, result } = args
  if (!launchPreparation.structuredLaunch && launchPreparation.startupPlanFailed) {
    return args.reportFailure(agentLaunchCommandErrorMessage())
  }
  if (!launchPreparation.effectiveAgent) {
    return true
  }
  const { plan, startupPlan, draftLaunchedNatively } = launchPreparation
  const dispatched = await dispatchCreatedWorkspaceAgentLaunch({
    requestId: args.requestId,
    target: args.target,
    payload: {
      kind: 'work-item-direct',
      repoId: launchArgs.repoId,
      agent: launchPreparation.effectiveAgent,
      route: launchPreparation.structuredLaunch ? 'structured-native-chat' : 'terminal-tui',
      prompt: args.draftContent,
      promptDelivery: args.promptDelivery,
      launchSource: launchArgs.launchSource,
      ...(result.setup ? { setup: result.setup } : {}),
      ...(result.defaultTabs ? { defaultTabs: result.defaultTabs } : {}),
      ...(plan?.requestedSurface ? { requestedSurface: plan.requestedSurface } : {}),
      ...(plan?.executionHostId ? { executionHostId: plan.executionHostId } : {}),
      ...(plan?.launchOptions ? { launchOptions: plan.launchOptions } : {}),
      ...(plan?.chatLaunchOptions !== undefined
        ? { chatLaunchOptions: plan.chatLaunchOptions }
        : {}),
      ...(launchPreparation.agentArgs !== undefined
        ? { agentArgs: launchPreparation.agentArgs }
        : {}),
      ...(launchPreparation.freshLaunchInputs?.actionAgentArgs !== undefined
        ? { actionAgentArgs: launchPreparation.freshLaunchInputs.actionAgentArgs }
        : {}),
      ...(launchPreparation.freshLaunchInputs?.sessionOptions
        ? { sessionOptions: launchPreparation.freshLaunchInputs.sessionOptions }
        : {}),
      ...(launchArgs.sessionOptionsYieldToAgentArgs
        ? { sessionOptionsYieldToAgentArgs: true as const }
        : {}),
      ...(launchArgs.launchPlatform ? { launchPlatform: launchArgs.launchPlatform } : {}),
      ...(startupPlan ? { startupPlan } : {}),
      ...(draftLaunchedNatively ? { draftLaunchedNatively: true } : {}),
      ...(args.isEnvironmentTarget ? { isEnvironmentTarget: true } : {})
    }
  })
  if (!dispatched.ok) {
    launchArgs.onFailureNotified?.()
    return false
  }
  return true
}
