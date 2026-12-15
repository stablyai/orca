import { withheldHostRecoveryMessage } from '@/lib/agent-session/launch/failure/agent-launch-failure'
import { confirmDirectWorkItemSetup, prepareDirectWorkItemSetup } from './direct-work-item-setup'
import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import type { DirectWorkItemLaunchResult } from './direct-work-item-setup'
import { useAppStore } from '@/store/index'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { resolveCreatedWorkspaceOtherOwner } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import {
  dispatchWorkItemDirectInOwnerWindow,
  launchPreparedDirectWorkItemInWindow
} from '@/lib/workspace/creation/work-item/launch-work-item-direct-cross-window'
import { createDirectWorkItemWorktree } from '@/lib/workspace/creation/work-item/launch-work-item-direct-worktree-create'
import {
  directWorkItemFailureReporter,
  resolveMrBaseErrorMessage,
  resolvePrHeadErrorMessage,
  unavailableAgentErrorMessage
} from '@/lib/workspace/creation/work-item/launch-work-item-direct-messages'
import type {
  GitHubPrStartPoint,
  GitLabMrStartPoint
} from '../../../../../../shared/worktree/types'
import {
  getDirectWorkItemIdentity,
  getDirectWorkItemWorkspaceNames
} from '@/lib/workspace/creation/work-item/launch-work-item-direct-draft'
import { getLaunchableWorkItemDraftContent } from '@/lib/work-items/linked-work-item-context'
import {
  directWorkItemAgentArgsError,
  resolveDirectMrStartPoint,
  resolveDirectPrStartPoint,
  prepareDirectLaunchContext,
  planDirectWorkItemLaunch,
  resolveDirectProspectiveAgent,
  captureDirectWorkItemLaunchArgs
} from '@/lib/workspace/creation/work-item/launch-work-item-direct-preflight'
import type { LaunchWorkItemDirectArgs } from '@/lib/workspace/creation/work-item/launch-work-item-direct-types'
import { prepareDirectWorkItemAgentLaunch } from '@/lib/workspace/creation/work-item/launch-work-item-direct-route-preparation'
import { planAgentSessionLaunch } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { assignUnassignedGitHubIssueOnStart } from '@/lib/assign-unassigned-github-issue-on-start'
/** Create/activate a workspace and deliver work-item context to its agent. Setup decisions, unresolved repos or unavailable agents fall back to the modal; paste failures retain the usable workspace and surface a notice. */
export async function launchWorkItemDirect(
  args: LaunchWorkItemDirectArgs
): Promise<DirectWorkItemLaunchResult> {
  const { item, repoId, openModalFallback, baseBranch } = args
  const { telemetrySource, launchSource, agentOverride } = args
  args = captureDirectWorkItemLaunchArgs(args)
  refreshGitBashBeforeCreate()
  let creationAccepted = false
  let failureAgent = agentOverride
  const reportFailure = directWorkItemFailureReporter(args.onFailureNotified, () => failureAgent)
  try {
    if (args.signal?.aborted) {
      return 'cancelled'
    }
    const store = useAppStore.getState()
    const assignUnassignedGitHubIssueOnStartEnabled =
      store.settings?.assignUnassignedGitHubIssuesOnStart === true
    const context = prepareDirectLaunchContext(store, args)
    if (!context) {
      return false
    }
    if (context.unavailable) {
      return context.unavailable.pending
        ? 'cancelled'
        : reportFailure(withheldHostRecoveryMessage(context.unavailable))
    }
    const { repo } = context
    const promptDelivery = args.promptDelivery ?? 'draft'
    const { itemType, itemNumber } = getDirectWorkItemIdentity(item)
    const setupDecision = await prepareDirectWorkItemSetup(
      repo,
      context.executionHostId,
      args.signal,
      args.onSetupRequired
    )
    if (setupDecision === 'review-request' || setupDecision === 'cancelled') {
      return setupDecision === 'cancelled' ? 'cancelled' : false
    }
    const { workspaceIntentName, workspaceName } = getDirectWorkItemWorkspaceNames(
      item,
      itemType,
      itemNumber
    )
    let reviewStart: GitHubPrStartPoint | GitLabMrStartPoint | undefined
    if (!baseBranch && itemNumber && itemType !== 'issue') {
      const resolveStartPoint =
        itemType === 'pr' ? resolveDirectPrStartPoint : resolveDirectMrStartPoint
      try {
        // Direct launch bypasses the picker but still needs the review's resolved head before git worktree add.
        reviewStart = await resolveStartPoint(repoId, itemNumber, context.target, item)
      } catch (error) {
        if (args.signal?.aborted) {
          return 'cancelled'
        }
        reportFailure(
          itemType === 'pr' ? resolvePrHeadErrorMessage() : resolveMrBaseErrorMessage(error)
        )
        openModalFallback()
        return false
      }
    }
    const resolvedBaseBranch = reviewStart?.baseBranch ?? baseBranch
    // Approve the orca.yaml at the start point the create checks out, so a PR's own setup is what's reviewed.
    const confirmedSetup = await confirmDirectWorkItemSetup(
      repo,
      context.executionHostId,
      setupDecision,
      { kind: 'base', baseBranch: resolvedBaseBranch },
      args.signal
    )
    if (confirmedSetup === 'cancelled') {
      return 'cancelled'
    }

    const projectPreflight = await context.projectContextPromise
    if (args.signal?.aborted) {
      return 'cancelled'
    }
    if (!projectPreflight) {
      return reportFailure(unavailableAgentErrorMessage())
    }
    const { prospectiveAgent, unavailable } = await resolveDirectProspectiveAgent(
      store,
      repo,
      projectPreflight.context,
      args
    )
    if (args.signal?.aborted) {
      return 'cancelled'
    }
    failureAgent = prospectiveAgent ?? undefined
    if (unavailable) {
      return reportFailure(unavailableAgentErrorMessage())
    }
    const requestId = createNonSecureContextUuid()
    const draftContent = await Promise.resolve(getLaunchableWorkItemDraftContent(item))
    if (args.signal?.aborted) {
      return 'cancelled'
    }
    const preflightInputs =
      prospectiveAgent && args.resolveLaunchInputs
        ? structuredClone(args.resolveLaunchInputs(prospectiveAgent))
        : undefined
    const preflightPlan = await planDirectWorkItemLaunch({
      requestId,
      prospectiveAgent,
      projectContext: projectPreflight.context,
      repoId,
      repoOwnerHostId: context.executionHostId,
      draftContent,
      promptDelivery,
      resolveSessionOptions: args.resolveSessionOptions,
      sessionOptions: args.sessionOptions,
      chatSessionOptions: args.chatSessionOptions,
      ...(preflightInputs ? { launchInputs: preflightInputs } : {}),
      launchChoice: args.launchChoice
    })
    if (args.signal?.aborted) {
      return 'cancelled'
    }
    const agentArgsError = directWorkItemAgentArgsError(
      preflightInputs ? preflightInputs.agentArgs : args.agentArgs,
      context.shell,
      Boolean(projectPreflight.context && preflightPlan?.route === 'structured-native-chat'),
      failureAgent
    )
    if (agentArgsError) {
      return reportFailure(agentArgsError)
    }

    if (args.signal?.aborted) {
      return 'cancelled'
    }
    creationAccepted = true
    args.onCreateAccepted?.()
    const result = await createDirectWorkItemWorktree({
      store,
      repoId,
      workspaceName,
      displayName: workspaceIntentName?.displayName ?? item.title,
      resolvedBaseBranch,
      setupDecision: confirmedSetup.setupDecision,
      confirmedSetup,
      telemetrySource,
      item,
      itemType,
      itemNumber,
      reviewStart,
      executionHostId: context.executionHostId,
      agent: prospectiveAgent
    })
    const { id: worktreeId, path: worktreePath } = result.worktree
    const otherOwner = resolveCreatedWorkspaceOtherOwner(result, context.executionHostId, {
      repoId
    })
    // Why: assignment is best-effort and can wait on gh; do not delay reveal.
    void assignUnassignedGitHubIssueOnStart({
      enabled: assignUnassignedGitHubIssueOnStartEnabled,
      item: { ...item, type: itemType, number: itemNumber },
      repoId,
      sourceContext: args.sourceContext
    }).catch(() => undefined)

    const launchPreparation = await prepareDirectWorkItemAgentLaunch({
      worktreeId,
      worktreePath,
      repoId,
      agentOverride,
      agentLaunchPreferences: args.agentLaunchPreferences,
      agentArgs: args.agentArgs,
      actionAgentArgs: args.actionAgentArgs,
      ...(args.sessionOptions ? { sessionOptions: args.sessionOptions } : {}),
      resolveLaunchInputs: args.resolveLaunchInputs,
      ...(preflightInputs ? { preflightInputs } : {}),
      chatSessionOptions: args.chatSessionOptions,
      resolveAgentArgs: args.resolveAgentArgs,
      resolveSessionOptions: args.resolveSessionOptions,
      launchChoice: args.launchChoice,
      sessionOptionsYieldToAgentArgs: args.sessionOptionsYieldToAgentArgs,
      repoConnectionId: context.repoConnectionId,
      repoHost: repo,
      latestStore: useAppStore.getState(),
      draftContent,
      promptDelivery,
      launchPlatform: args.launchPlatform,
      repoLaunchHost: context.repoLaunchHost,
      repoProjectRuntime: context.repoProjectRuntime,
      planLaunch: planAgentSessionLaunch,
      requestId,
      preflightPlan
    })
    if (launchPreparation.unavailable) {
      if (!otherOwner) {
        activateAndRevealWorktree(worktreeId, {
          sidebarRevealBehavior: 'auto',
          setup: result.setup,
          defaultTabs: result.defaultTabs
        })
      }
      return reportFailure(unavailableAgentErrorMessage())
    }
    const { effectiveAgent, startupPlan, draftLaunchedNatively, startupPlanFailed, plan } =
      launchPreparation
    if (otherOwner) {
      return await dispatchWorkItemDirectInOwnerWindow({
        requestId,
        launchArgs: args,
        target: otherOwner,
        result,
        launchPreparation,
        draftContent,
        promptDelivery,
        isEnvironmentTarget: context.target.kind === 'environment',
        reportFailure
      })
    }
    return launchPreparedDirectWorkItemInWindow({
      worktreeId,
      executionHostId: context.executionHostId,
      activate: true,
      setup: result.setup,
      defaultTabs: result.defaultTabs,
      effectiveAgent,
      structuredLaunch: launchPreparation.structuredLaunch,
      plan,
      startupPlan,
      draftLaunchedNatively,
      startupPlanFailed,
      draftContent,
      promptDelivery,
      launchSource,
      agentArgs: launchPreparation.agentArgs,
      freshLaunchInputs: launchPreparation.freshLaunchInputs,
      sessionOptionsYieldToAgentArgs: args.sessionOptionsYieldToAgentArgs,
      launchPlatform: args.launchPlatform,
      isEnvironmentTarget: context.target.kind === 'environment',
      onFailureNotified: () => args.onFailureNotified?.(),
      reportFailure
    }).ok
  } catch (error) {
    if (!creationAccepted && args.signal?.aborted) {
      return 'cancelled'
    }
    return reportFailure(readIpcErrorDetail(error) ?? 'Failed to create workspace.')
  }
}
