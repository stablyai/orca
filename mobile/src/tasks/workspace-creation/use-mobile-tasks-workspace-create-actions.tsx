import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import {
  createdWorkspaceWarning,
  hostNewWorktreeSessionRoute,
  type CreatedWorkspaceWarning
} from '../../host-new-worktree-session-route'
import { workspaceRouteHref } from '../../navigation/workspace-execution-host'
import { taskRepoClient, taskRepoServer } from '../repositories/task-repo-host-routing'
import { settingsRead } from '../../settings/mobile-settings-read-operations'
import type { WorkspaceSshStateModel } from './use-mobile-tasks-workspace-ssh-state'
import { connectionHostStatus } from '../../query/host-status-query'
import { readAgentLaunchSupport } from '../../session/agent-launch/agent-launch-request'
import { seedMobileCreatedChatDraft } from '../../session/native-chat/composer/drafts/mobile-created-chat-draft'
import { uncertainCreateMessage } from '../../new-workspace/creation/runtime/new-workspace-create-copy'
import { readNewWorktreeRuntimeCapabilities } from '../../new-workspace/creation/worktree-create-capability'
import { createWorktreeWithNameRetry } from '../../new-workspace/creation/worktree-create-retry'
import {
  type WorkspaceAgentChoice,
  isWorkspaceAgentEnabled,
  pickWorkspaceAgent
} from '../../new-workspace/creation/workspace-agent-selection'
import { buildTaskWorkspaceCreateParams } from '../../new-workspace/creation/workspace-create-params'
import { getUsableLinearBranchName } from '../../../../src/shared/new-workspace/workspace-source'
import {
  createMayRunSetup,
  resolveCreateSetupApproval,
  type CreateSetupApproval
} from '../../new-workspace/creation/setup-hook-trust'
import { createdSetupReviewPrompt } from '../../new-workspace/creation/created-worktree-setup-review'
import { setupHooksCreateSource } from '../../../../src/shared/worktree/setup-hooks-create-source'
import { shouldResolveHostedReviewStartPoint } from '../../new-workspace/creation/hosted-review-start-point'
import { useCallback } from 'react'
import type { ActionableTaskItem, HostedStartPoint } from '../mobile-tasks-project-workspace-types'
import type { SetupDecision } from '../mobile-tasks-provider-detail-types'
import type { RuntimeTaskSettings } from '../mobile-tasks-view-state-types'
import type { WorkspaceCreateParams } from '../../new-workspace/creation/workspace-create-params'
import {
  worktreeMrBaseResolve,
  worktreePrBaseResolve
} from '../../new-workspace/creation/mobile-workspace-create-operations'

export function useMobileTasksWorkspaceCreateActions(model: WorkspaceSshStateModel) {
  const {
    client,
    ensureWorkspaceSshReady,
    getWorkspaceTargetRepo,
    hostCapabilities,
    hostId,
    repos,
    resolveCreateSetupDecision,
    router,
    runtimeTaskSettings,
    setActionItem,
    setCreatingKey,
    setError,
    setOrcaYamlTrustPrompt,
    setRuntimeTaskSettings,
    setSetupPrompt,
    setWorkspaceAgent,
    setWorkspaceAgentOverridden,
    setWorkspaceCreateDraft,
    taskStateHydrated,
    tasksSupported,
    trustedOrcaHooks,
    workspaceDetectedAgentIds,
    workspaceLastAutoName
  } = model
  const createWorkspace = useCallback(
    async (
      item: ActionableTaskItem,
      repoIdOverride?: string,
      setupOverride?: Exclude<SetupDecision, 'inherit'>,
      agentOverride?: WorkspaceAgentChoice,
      workspaceNameOverride?: string,
      noteOverride?: string,
      baseBranchOverride?: string,
      branchNameOverride?: string,
      sparseCheckoutOverride?: { directories: string[]; presetId?: string },
      approved?: { setup?: CreateSetupApproval; hostedStartPoint?: HostedStartPoint }
    ): Promise<void> => {
      if (!client || !tasksSupported || !taskStateHydrated) {
        return
      }
      setCreatingKey(item.key)
      setError('')
      try {
        const targetRepo = getWorkspaceTargetRepo(item, repoIdOverride)
        if (!targetRepo) {
          throw new Error(
            item.provider === 'linear'
              ? translate(
                  'tasks.workspaceCreateDrawer.addRepository',
                  'Add a Git repository before creating a Linear workspace.'
                )
              : translate('tasks.workspaceCreateDrawer.repositoryNotFound', 'Repository not found.')
          )
        }
        await ensureWorkspaceSshReady(targetRepo)
        let latestRuntimeTaskSettings = runtimeTaskSettings
        try {
          const settingsReply = await settingsRead.request(client)
          const settingsResult = settingsRead.interpret(settingsReply)
          if (settingsResult.accepted) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
            latestRuntimeTaskSettings = (settingsResult.value ?? {}) as RuntimeTaskSettings
            setRuntimeTaskSettings(latestRuntimeTaskSettings)
          }
        } catch {
          // Detection refresh is best-effort; the runtime validates again before spawning.
        }
        const selectedAgent =
          agentOverride &&
          (agentOverride === 'blank' ||
            isWorkspaceAgentEnabled(agentOverride, latestRuntimeTaskSettings.disabledTuiAgents))
            ? agentOverride
            : pickWorkspaceAgent(latestRuntimeTaskSettings, workspaceDetectedAgentIds)
        if (
          agentOverride &&
          agentOverride !== 'blank' &&
          !isWorkspaceAgentEnabled(agentOverride, latestRuntimeTaskSettings.disabledTuiAgents)
        ) {
          setWorkspaceAgent(selectedAgent)
          setWorkspaceAgentOverridden(false)
          throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
        }
        const setupResolution = await resolveCreateSetupDecision(targetRepo, setupOverride)
        const comment = noteOverride?.trim()
        if (setupResolution.kind === 'prompt') {
          // Honor per-workspace setup policy by asking before create, matching desktop.
          setSetupPrompt({
            item,
            ...(repoIdOverride ? { repoIdOverride } : {}),
            ...(agentOverride ? { agentOverride } : {}),
            ...(workspaceNameOverride ? { workspaceNameOverride } : {}),
            ...(comment ? { noteOverride: comment } : {}),
            ...(baseBranchOverride ? { baseBranchOverride } : {}),
            ...(branchNameOverride ? { branchNameOverride } : {}),
            ...(sparseCheckoutOverride ? { sparseCheckoutOverride } : {}),
            repoName: targetRepo.displayName,
            command: setupResolution.command,
            source: setupResolution.source
          })
          return
        }
        const setupDecision = setupResolution.decision
        const trimmedWorkspaceName = workspaceNameOverride?.trim() ?? ''
        const nameIsAutoManaged =
          !trimmedWorkspaceName || trimmedWorkspaceName === workspaceLastAutoName
        let params: WorkspaceCreateParams
        let hostedStartPoint = approved?.hostedStartPoint
        if (item.provider === 'github') {
          const source = item.source
          if (
            !hostedStartPoint &&
            shouldResolveHostedReviewStartPoint({
              type: source.type,
              baseBranchOverride
            })
          ) {
            const reply = await worktreePrBaseResolve.request(
              client,
              {
                repo: `id:${source.repoId}`,
                prNumber: source.number,
                ...(source.branchName ? { headRefName: source.branchName } : {}),
                ...(source.isCrossRepository !== undefined
                  ? { isCrossRepository: source.isCrossRepository }
                  : {})
              },
              { timeoutMs: 30_000 }
            )
            const result = worktreePrBaseResolve.interpret(reply)
            if ('error' in result) {
              throw new Error(result.error)
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolved arm requires `baseBranch` and passes the rest of the start point through, because the create params spread the record and the host reads what it recognises.
            hostedStartPoint = result as HostedStartPoint
          }
          params = buildTaskWorkspaceCreateParams({
            item,
            targetRepoId: targetRepo.id,
            setupDecision,
            agent: selectedAgent,
            workspaceName: workspaceNameOverride,
            note: comment,
            baseBranch: baseBranchOverride,
            branchNameOverride,
            sparseCheckout: sparseCheckoutOverride,
            hostedStartPoint,
            nameIsAutoManaged
          })
        } else if (item.provider === 'gitlab') {
          const source = item.source
          if (
            !hostedStartPoint &&
            shouldResolveHostedReviewStartPoint({
              type: source.type,
              baseBranchOverride
            })
          ) {
            const reply = await worktreeMrBaseResolve.request(
              client,
              {
                repo: `id:${source.repoId}`,
                mrIid: source.number,
                ...(source.branchName ? { sourceBranch: source.branchName } : {}),
                ...(source.isCrossRepository !== undefined
                  ? { isCrossRepository: source.isCrossRepository }
                  : {})
              },
              { timeoutMs: 30_000 }
            )
            const result = worktreeMrBaseResolve.interpret(reply)
            if ('error' in result) {
              throw new Error(result.error)
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as the PR arm above.
            hostedStartPoint = result as HostedStartPoint
          }
          params = buildTaskWorkspaceCreateParams({
            item,
            targetRepoId: targetRepo.id,
            setupDecision,
            agent: selectedAgent,
            workspaceName: workspaceNameOverride,
            note: comment,
            baseBranch: baseBranchOverride,
            branchNameOverride,
            sparseCheckout: sparseCheckoutOverride,
            hostedStartPoint,
            nameIsAutoManaged
          })
        } else {
          params = buildTaskWorkspaceCreateParams({
            item,
            targetRepoId: targetRepo.id,
            setupDecision,
            agent: selectedAgent,
            workspaceName: workspaceNameOverride,
            note: comment,
            baseBranch: baseBranchOverride,
            // As desktop: Linear's suggested branch unless a picked base named the workspace.
            branchNameOverride:
              branchNameOverride ??
              (item.provider === 'linear'
                ? getUsableLinearBranchName(item.source.branchName)
                : undefined),
            sparseCheckout: sparseCheckoutOverride,
            nameIsAutoManaged
          })
        }
        let approvedSetup = approved?.setup
        // The checkout may lack setup the created branch has, so check whenever setup isn't skipped.
        if (createMayRunSetup(setupDecision, setupResolution.runPolicy) && !approvedSetup) {
          const resolved = await resolveCreateSetupApproval({
            client,
            trust: trustedOrcaHooks,
            repos,
            repo: targetRepo,
            createSource: setupHooksCreateSource(params) ?? { kind: 'base' }
          })
          if ('ask' in resolved) {
            setSetupPrompt(null)
            setOrcaYamlTrustPrompt({
              item,
              ...(repoIdOverride ? { repoIdOverride } : {}),
              setupOverride: 'run',
              ...(agentOverride ? { agentOverride } : {}),
              ...(workspaceNameOverride ? { workspaceNameOverride } : {}),
              ...(comment ? { noteOverride: comment } : {}),
              ...(baseBranchOverride ? { baseBranchOverride } : {}),
              ...(branchNameOverride ? { branchNameOverride } : {}),
              ...(sparseCheckoutOverride ? { sparseCheckoutOverride } : {}),
              ...(hostedStartPoint ? { hostedStartPoint } : {}),
              ...resolved.ask
            })
            return
          }
          approvedSetup = resolved.approved
        }
        const targetClient = taskRepoClient(client, targetRepo)
        const targetServer = taskRepoServer(targetRepo)
        const serverCapabilities = targetServer
          ? readNewWorktreeRuntimeCapabilities(targetClient)
          : null
        const desktopCapabilities =
          hostCapabilities && hostCapabilities.length > 0
            ? hostCapabilities
            : connectionHostStatus(targetClient)?.status.capabilities
        const agentLaunchSupported = serverCapabilities
          ? serverCapabilities.then((capabilities) => capabilities?.agentLaunch ?? false)
          : readAgentLaunchSupport(desktopCapabilities)
        const worktreeCreateIdempotency = serverCapabilities
          ? serverCapabilities.then(
              (capabilities) => capabilities?.worktreeCreateIdempotency ?? false
            )
          : false
        const draftUrl = item.source.url?.trim() ?? ''
        const agentLaunch =
          selectedAgent !== 'blank'
            ? {
                agent: selectedAgent,
                supported: agentLaunchSupported,
                ...(draftUrl ? { prompt: { text: draftUrl, delivery: 'draft' as const } } : {})
              }
            : undefined
        const created = await createWorktreeWithNameRetry({
          client: targetClient,
          baseName: String(params.name),
          worktreeCreateIdempotency,
          approvedSetupHash: approvedSetup?.approvedSetupHash,
          ...(params.branchNameOverride ? { maxAttempts: 1 } : {}),
          ...(agentLaunch ? { agentLaunch } : {}),
          buildParams: (name) => ({ ...params, name })
        })
        if ('error' in created) {
          throw new Error(created.replayed ? uncertainCreateMessage(false) : created.error)
        }
        if (created.structuredTabId && draftUrl) {
          await seedMobileCreatedChatDraft(
            hostId,
            created.worktreeId,
            created.structuredTabId,
            draftUrl
          )
        }
        triggerSuccess()
        setActionItem(null)
        setWorkspaceCreateDraft(null)
        setSetupPrompt(null)
        const open = (notice?: CreatedWorkspaceWarning) => {
          // Use the shared route builder so special characters in host ids are encoded for bridge validation.
          router.push(
            workspaceRouteHref(
              hostNewWorktreeSessionRoute(
                hostId,
                created.worktreeId,
                created.name || item.title,
                createdWorkspaceWarning(created.warning, notice)
              ),
              targetServer
            )
          )
        }
        const mismatch = created.setupTrustMismatch
        if (!mismatch) {
          open()
          return
        }
        // The host skipped setup because the created branch's differs from what was approved.
        setOrcaYamlTrustPrompt({
          item,
          ...createdSetupReviewPrompt({
            repo: targetRepo,
            repos,
            trust: trustedOrcaHooks,
            mismatch
          }),
          created: { worktreeId: created.worktreeId, executionHost: targetServer, open }
        })
      } catch (err) {
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.worktreeCreateRetry.createFailed', 'Failed to create workspace')
        )
      } finally {
        setCreatingKey(null)
      }
    },
    [
      client,
      ensureWorkspaceSshReady,
      getWorkspaceTargetRepo,
      hostCapabilities,
      hostId,
      repos,
      resolveCreateSetupDecision,
      router,
      runtimeTaskSettings,
      taskStateHydrated,
      tasksSupported,
      trustedOrcaHooks,
      workspaceDetectedAgentIds,
      workspaceLastAutoName
    ]
  )
  return { ...model, createWorkspace }
}

export type WorkspaceCreateActionsModel = ReturnType<typeof useMobileTasksWorkspaceCreateActions>
