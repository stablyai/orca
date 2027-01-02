import { pickApprovedSetupHashes } from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { callerLaunchSource } from '../../../../agent-launch/agent-started-telemetry'
import type { z } from 'zod'
import { resolveRuntimeNavigationTarget } from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeCommands } from '../../../construction/runtime-commands-contract'
import type { RuntimeManagedWorktreeCreateArgs } from '../../../workspaces/creation/runtime-managed-worktree-create-types'
import {
  hostQualifiedRepoSelector,
  type RuntimeRepoSelector
} from '../../../workspaces/catalog/runtime-repo-selector'
import { resolveWorkspaceStatusInput } from '#shared/workspace/status/workspace-status-warning'
import type { WorktreeCreate } from '../../../../../shared/rpc-contract/workspaces/worktree-create-params'
import { normalizePRCheckHeadSha } from '#shared/github/checks/pr-check-head'
import type { RpcContext } from '../../core'
import { isAgentCommand } from '../../callers/agent-command'

type WorktreeCreateParams = z.infer<typeof WorktreeCreate>
type CreateProvenance = Pick<
  RuntimeManagedWorktreeCreateArgs,
  'automationProvenance' | 'cliProvenance' | 'creatorProvenance'
>

/** The create's repo, narrowed to `repoHostId` when the caller named one. */
export function worktreeCreateRepoSelector(
  params: Pick<WorktreeCreateParams, 'repo' | 'repoHostId'>
): RuntimeRepoSelector {
  return hostQualifiedRepoSelector(params.repo, params.repoHostId)
}

/** Resolve inside the replay boundary. A retry still names the same PR after its head moves. */
export async function resolveWorktreePrCheckout(
  params: WorktreeCreateParams,
  context: RpcContext,
  repoId: string
): Promise<WorktreeCreateParams> {
  const prNumber = params.linkedPR
  if (prNumber == null) {
    throw new Error('Missing PR number for checkout.')
  }
  const repo = `id:${repoId}`
  const result = await context.runtime.parts.workspaces.resolveManagedPrBase({
    repoSelector: repo,
    prNumber,
    wakeWslDistro: !params.automationProvenanceRequest && !(await isAgentCommand(context))
  })
  if ('error' in result) {
    throw new Error(result.error)
  }
  const { baseBranch, headSha, branchNameOverride, compareBaseRef, pushTarget } = result
  if (!normalizePRCheckHeadSha(headSha) || headSha !== baseBranch || !branchNameOverride?.trim()) {
    throw new Error(`Could not resolve a pinned head and branch for PR #${prNumber}.`)
  }
  return {
    ...params,
    repo,
    baseBranch,
    branchNameOverride,
    compareBaseRef,
    pushTarget,
    setupDecision: params.setupDecision ?? (params.runHooks ? 'run' : 'skip')
  }
}

export function buildManagedWorktreeCreateArgs(
  params: WorktreeCreateParams,
  provenance: CreateProvenance,
  origin?: Parameters<typeof terminalImageViewerSupported>[0] & {
    windowKey?: string
    callerScope?: { kind: string }
    runtime?: { parts: { commands: Pick<RuntimeCommands, 'getUIState'> } }
  }
): RuntimeManagedWorktreeCreateArgs {
  const viewerSupported = origin && terminalImageViewerSupported(origin)
  const launchSource = callerLaunchSource(origin ?? {}, params.launchSource)
  // Why: another owner's provenance is a label only; this host's create policy stays as before.
  const hostAutomationCreate =
    provenance.automationProvenance !== undefined &&
    provenance.automationProvenance.origin !== 'client'
  return {
    ...(origin?.windowKey ? { creatorWindowKey: origin.windowKey } : {}),
    repoSelector: worktreeCreateRepoSelector(params),
    // A phone's retry key is the identity of its creation.
    creationId: params.creationId ?? params.clientMutationId,
    ...(viewerSupported !== undefined ? { terminalImageViewerSupported: viewerSupported } : {}),
    name: params.name ?? '',
    // Absent means the user typed the name, which must never be retired.
    ...(params.nameWasGenerated === true ? { nameWasGenerated: true } : {}),
    baseBranch: params.baseBranch,
    ...(params.selectedGitMemberIds ? { selectedGitMemberIds: params.selectedGitMemberIds } : {}),
    ...(params.memberBaseBranches ? { memberBaseBranches: params.memberBaseBranches } : {}),
    compareBaseRef: params.compareBaseRef,
    branchNameOverride: params.branchNameOverride,
    ...(params.branchIntent ? { branchIntent: params.branchIntent } : {}),
    linkedIssue: params.linkedIssue,
    linkedPR: params.linkedPR,
    linkedLinearIssue: params.linkedLinearIssue,
    linkedLinearIssueWorkspaceId: params.linkedLinearIssueWorkspaceId,
    linkedLinearIssueOrganizationUrlKey: params.linkedLinearIssueOrganizationUrlKey,
    linkedGitLabMR: params.linkedGitLabMR,
    linkedGitLabIssue: params.linkedGitLabIssue,
    linkedBitbucketPR: params.linkedBitbucketPR,
    linkedAzureDevOpsPR: params.linkedAzureDevOpsPR,
    linkedGiteaPR: params.linkedGiteaPR,
    linkedWorkItem: params.linkedWorkItem,
    linkedItems: params.linkedItems,
    linkedTaskSourceContext: params.linkedTaskSourceContext,
    comment: params.comment,
    displayName: params.displayName,
    displayNameKind: params.displayNameKind,
    telemetrySource: params.telemetrySource,
    workspaceStatus: resolveWorkspaceStatusInput(
      params.workspaceStatus,
      () => origin?.runtime?.parts.commands.getUIState().workspaceStatuses
    ),
    manualOrder: params.manualOrder,
    ...(params.nestWorkspaces !== undefined ? { nestWorkspaces: params.nestWorkspaces } : {}),
    ...(params.refreshLocalBaseRefOnWorktreeCreate !== undefined
      ? { refreshLocalBaseRefOnWorktreeCreate: params.refreshLocalBaseRefOnWorktreeCreate }
      : {}),
    ...(params.localBaseRefSuggestionDismissed !== undefined
      ? { localBaseRefSuggestionDismissed: params.localBaseRefSuggestionDismissed }
      : {}),
    sparseCheckout: params.sparseCheckout,
    pushTarget: params.pushTarget,
    runHooks: params.runHooks === true,
    activate: params.activate === true,
    // Mobile needs host-renderer provisioning; CLI activation also belongs to the host, not its observers.
    navigation: resolveRuntimeNavigationTarget({
      ...(params.navigation
        ? {
            // Older CLIs hardcode 'all' for --activate/--run-hooks; neither flag requests a client broadcast.
            navigation:
              params.cliProvenanceRequest !== undefined && params.navigation === 'all'
                ? ('host' as const)
                : params.navigation
          }
        : {}),
      ...(origin?.clientKind === 'runtime' && params.cliProvenanceRequest === undefined
        ? { clientKind: origin.clientKind }
        : {}),
      defaultTarget: 'host'
    }),
    setupDecision: params.setupDecision,
    ...pickApprovedSetupHashes(params),
    ...(params.setupOnly !== undefined ? { setupOnly: params.setupOnly } : {}),
    createdWithAgent: params.createdWithAgent ?? params.startupAgent,
    ...(params.agentStartedLater ? { agentStartedLater: params.agentStartedLater } : {}),
    ...provenance,
    ...(params.botOwner && origin?.pairedDeviceId && origin.callerScope?.kind !== 'bot-share'
      ? { botOwner: { ...params.botOwner, how: 'created' as const } }
      : {}),
    // Only user-visible creates offer offline fallback; automation retains the network error.
    ...(hostAutomationCreate ? {} : { allowLocalBaseFallback: true }),
    // An automation's create is background work: its terminals never start a stopped WSL distro.
    ...(hostAutomationCreate ? {} : { wslUserAct: true as const }),
    startup: params.startupCommand
      ? {
          command: params.startupCommand,
          ...(params.startupEnv ? { env: params.startupEnv } : {}),
          ...(params.startupLaunchConfig ? { launchConfig: params.startupLaunchConfig } : {}),
          ...(params.startupCommandDelivery
            ? { startupCommandDelivery: params.startupCommandDelivery }
            : {})
        }
      : undefined,
    ...(params.startupAgent ? { startupAgent: params.startupAgent } : {}),
    ...(params.startupPrompt !== undefined ? { startupPrompt: params.startupPrompt } : {}),
    ...(launchSource ? { startupLaunchSource: launchSource } : {}),
    ...(params.startupAgentArgs !== undefined ? { startupAgentArgs: params.startupAgentArgs } : {}),
    ...(params.startupSessionOptions
      ? { startupSessionOptions: params.startupSessionOptions }
      : {}),
    ...(params.startupLaunchPreferences
      ? { startupLaunchPreferences: params.startupLaunchPreferences }
      : {}),
    startupDraft: params.startupDraft,
    lineage: {
      parentWorkspace: params.parentWorkspace,
      ...(params.parentWorkspaceOrigin ? { parentWorkspaceOrigin: 'manual' as const } : {}),
      envParentWorkspace: params.envParentWorkspace,
      parentWorktree: params.parentWorktree,
      ...(params.matchFolderWorkspaces ? { matchFolderWorkspaces: true as const } : {}),
      ...(params.crossStoreParent ? { crossStoreParent: params.crossStoreParent } : {}),
      ...(params.crossStoreParentInferredFrom
        ? { crossStoreParentInferredFrom: params.crossStoreParentInferredFrom }
        : {}),
      ...(params.cwdParentWorktree ? { cwdParentWorktree: params.cwdParentWorktree } : {}),
      ...(params.cwdParentAmbiguous === true
        ? { cwdParentAmbiguous: params.cwdParentAmbiguous }
        : {}),
      noParent: params.noParent === true,
      callerTerminalHandle: params.callerTerminalHandle,
      ...(params.callerAgentSessionId && !origin?.pairedDeviceId
        ? { callerAgentSessionId: params.callerAgentSessionId }
        : {}),
      orchestrationContext: params.orchestrationContext
    }
  }
}
