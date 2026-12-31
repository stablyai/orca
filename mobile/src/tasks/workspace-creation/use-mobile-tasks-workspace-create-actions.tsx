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
import type { WorkspaceCreationModel } from './use-workspace-creation'
import type { WorkspaceSshActions } from './use-mobile-tasks-workspace-ssh-state'
import { connectionHostStatus } from '../../query/host-status-query'
import { readAgentLaunchSupport } from '../../session/agent-launch/agent-launch-request'
import { seedMobileCreatedChatDraft } from '../../session/native-chat/composer/drafts/mobile-created-chat-draft'
import { uncertainCreateMessage } from '../../new-workspace/creation/runtime/new-workspace-create-copy'
import { readNewWorktreeRuntimeCapabilities } from '../../new-workspace/creation/worktree-create-capability'
import { createWorktreeWithNameRetry } from '../../new-workspace/creation/worktree-create-retry'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import {
  isWorkspaceAgentEnabled,
  pickWorkspaceAgent
} from '../../new-workspace/creation/workspace-agent-selection'
import { buildTaskWorkspaceCreateParams } from '../../new-workspace/creation/workspace-create-params'
import { getUsableLinearBranchName } from '#shared/new-workspace/workspace-source'
import {
  createMayRunSetup,
  resolveCreateSetupApproval,
  type CreateSetupApproval
} from '../../new-workspace/creation/setup-hook-trust'
import { createdSetupReviewPrompt } from '../../new-workspace/creation/created-worktree-setup-review'
import { setupHooksCreateSource } from '#shared/worktree/setup-hooks-create-source'
import { shouldResolveHostedReviewStartPoint } from '../../new-workspace/creation/hosted-review-start-point'
import { useCallback } from 'react'
import { taskItemResultKey } from '../item-detail/github-task-identity'
import type { TaskWorkspaceCreateRequest } from '../mobile-tasks-project-workspace-types'
import type { RuntimeTaskSettings } from '../mobile-tasks-view-state-types'
import {
  resolveComposerHostedItemBase,
  type ComposerHostedBase
} from '../../new-workspace/source-selection/composer-source-base-resolve'

export function useMobileTasksWorkspaceCreateActions(
  model: WorkspaceCreationModel & WorkspaceSshActions
) {
  const {
    client,
    ensureWorkspaceSshReady,
    form,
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
    clearItemFailure,
    setMergeMethodTaskItem,
    setOrcaYamlTrustPrompt,
    setPendingHostedMerge,
    setPendingHostedStateChange,
    setRuntimeTaskSettings,
    setSetupPrompt,
    setWorkspaceRepoPickerItem,
    taskStateHydrated,
    tasksSupported,
    trustedOrcaHooks,
    updateForm,
    workspaceDetectedAgentIds
  } = model
  const createWorkspace = useCallback(
    async (
      asked: TaskWorkspaceCreateRequest,
      approved?: { setup?: CreateSetupApproval; hostedStartPoint?: ComposerHostedBase }
    ): Promise<void> => {
      const {
        item,
        repoIdOverride,
        setupOverride,
        agentOverride,
        workspaceNameOverride,
        noteOverride,
        baseBranchOverride,
        branchNameOverride,
        sparseCheckoutOverride
      } = asked
      if (!client || !tasksSupported || !taskStateHydrated) {
        return
      }
      setCreatingKey(item.key)
      setError('')
      clearItemFailure(taskItemResultKey(item), 'create')
      try {
        const targetRepo = getWorkspaceTargetRepo(item, repoIdOverride)
        if (!targetRepo) {
          throw new Error(
            item.provider === 'linear' && !repoIdOverride
              ? translate(
                  'tasks.workspaceCreateDrawer.addRepository',
                  'Add a Git repository before creating a Linear workspace.'
                )
              : translate('tasks.workspaceCreateDrawer.repositoryNotFound', 'Repository not found.')
          )
        }
        // A setup question can outlive the repo list, so its answer goes to the repo it named or nowhere.
        const request = { ...asked, repoIdOverride: targetRepo.id }
        await ensureWorkspaceSshReady(targetRepo)
        const readSetup = () => resolveCreateSetupDecision(targetRepo, setupOverride)
        const setupRead = readSetup()
        // A disabled agent throws before this is awaited.
        void setupRead.catch(() => {})
        let latestRuntimeTaskSettings = runtimeTaskSettings
        let settingsFailed = false
        try {
          const settingsReply = await settingsRead.request(client)
          const settingsResult = settingsRead.interpret(settingsReply)
          if (settingsResult.accepted) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
            latestRuntimeTaskSettings = (settingsResult.value ?? {}) as RuntimeTaskSettings
            setRuntimeTaskSettings(latestRuntimeTaskSettings)
          }
        } catch {
          settingsFailed = true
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
          updateForm({ agent: selectedAgent, agentOverridden: false })
          throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
        }
        // A dropped connection fails both reads; the retry waits for the reconnect.
        const setupResolution = await (settingsFailed ? setupRead.catch(readSetup) : setupRead)
        if (setupResolution.kind === 'prompt') {
          // Honor per-workspace setup policy by asking before create, matching desktop.
          setSetupPrompt({
            request,
            repoName: targetRepo.displayName,
            command: setupResolution.command,
            source: setupResolution.source
          })
          return
        }
        const setupDecision = setupResolution.decision
        const trimmedWorkspaceName = workspaceNameOverride?.trim() ?? ''
        const nameIsAutoManaged =
          !trimmedWorkspaceName || trimmedWorkspaceName === form.lastAutoName
        let hostedStartPoint = approved?.hostedStartPoint
        if (
          !hostedStartPoint &&
          (item.provider === 'github' || item.provider === 'gitlab') &&
          shouldResolveHostedReviewStartPoint({ type: item.source.type, baseBranchOverride })
        ) {
          const source = item.source
          hostedStartPoint =
            (await resolveComposerHostedItemBase({
              client,
              repoId: source.repoId,
              provider: item.provider,
              type: source.type,
              number: source.number,
              branchName: source.branchName,
              baseRefName: source.baseRefName,
              isCrossRepository: source.isCrossRepository,
              state: source.state,
              ...(item.provider === 'github' ? { headSha: item.source.headSha } : {})
            })) ?? undefined
        }
        const params = buildTaskWorkspaceCreateParams({
          item,
          targetRepo,
          setupDecision,
          agent: selectedAgent,
          workspaceName: workspaceNameOverride,
          note: noteOverride,
          baseBranch: baseBranchOverride || hostedStartPoint?.baseBranch,
          compareBaseRef: hostedStartPoint?.compareBaseRef,
          // As desktop: Linear's suggested branch unless a picked base named the workspace.
          branchNameOverride:
            branchNameOverride ??
            (item.provider === 'linear'
              ? getUsableLinearBranchName(item.source.branchName)
              : hostedStartPoint?.branchNameOverride),
          pushTarget: hostedStartPoint?.pushTarget,
          sparseCheckout: sparseCheckoutOverride,
          nameIsAutoManaged,
          jiraIssueKeyCasing: latestRuntimeTaskSettings.jiraIssueKeyCasing
        })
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
              request,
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
        }).catch((error: unknown) => {
          // A lost reply may still have created it, as a refused resend may have.
          throw isRpcDeliveryUnknown(error) ? new Error(uncertainCreateMessage(false)) : error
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
        // Its page closes here, so an unanswered question about it would be left over the list.
        setMergeMethodTaskItem(null)
        setPendingHostedMerge(null)
        setPendingHostedStateChange((current) => (current?.source === 'task' ? null : current))
        // This list is drawn above every screen, so it would cover the new session.
        setWorkspaceRepoPickerItem(null)
        updateForm({ target: null })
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
          request,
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
        // The reason shows in the sheet under this question.
        setSetupPrompt(null)
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.worktreeCreateRetry.createFailed', 'Failed to create workspace'),
          item,
          'create'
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
      form.lastAutoName
    ]
  )
  return { createWorkspace }
}
