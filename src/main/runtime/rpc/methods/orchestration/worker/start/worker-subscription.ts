import {
  isWslShellName,
  resolveLocalWindowsTerminalRuntimeOptions
} from '../../../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { isWslUncPath } from '../../../../../../../shared/file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../../shared/execution-host/execution-host'
import {
  resolveLocalLaunchScopeRuntime,
  resolveLocalProjectRuntimeForRepo
} from '../../../../../../workspaces/execution-host/local-project-runtime-resolution'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveDispatchCallerWorktreeId } from '../../orchestration-caller-workspace'
import { resolveWorkerWorktreeCreationTarget } from './placement/worker-worktree-creation'
import {
  BotAgentSetupSchema,
  validFallbacks
} from '../../../../../../../shared/bots/settings/bot-agent-setup'
import { agentChatPermissionModes } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { chooseSubscription } from '../../../../../../providers/accounts/subscription-fallback'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { CoordinatorChatPermission } from './worker-chat-permission'
import type { WorkerStartInput } from './worker-start-input'

/** Never let the host's readings decide whether a WSL or remote project can run. */
async function workerUsesHostSubscriptions(
  runtime: OrcaRuntimeService,
  params: WorkerStartInput,
  caller: OrchestrationEntryCaller | undefined
): Promise<boolean> {
  const requestedWorktree = params.worktree ?? 'current'
  const callerWorktreeId = await resolveDispatchCallerWorktreeId(runtime, params.from, caller)
  const store = runtime.requireStore()
  if (requestedWorktree === 'new-child' || requestedWorktree === 'new-top-level') {
    const target = await resolveWorkerWorktreeCreationTarget({
      runtime,
      requestedWorktree,
      callerWorktreeId,
      repo: params.repo
    })
    const repo = await runtime.showRepo(target.repoSelector)
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID || isWslUncPath(repo.path)) {
      return false
    }
    const project = resolveLocalProjectRuntimeForRepo(store, repo)
    return project
      ? project.status === 'resolved' && project.runtime.kind !== 'wsl'
      : process.platform !== 'win32'
  }
  const scope = await runtime.showTerminalWorkspaceLaunchScope(
    requestedWorktree === 'current' ? `id:${callerWorktreeId}` : requestedWorktree
  )
  if (
    scope.connectionId ||
    isWslUncPath(scope.path) ||
    (scope.repo && getRepoExecutionHostId(scope.repo) !== LOCAL_EXECUTION_HOST_ID) ||
    (scope.folderWorkspace?.executionHostId &&
      scope.folderWorkspace.executionHostId !== LOCAL_EXECUTION_HOST_ID)
  ) {
    return false
  }
  const project = resolveLocalLaunchScopeRuntime(store, scope)
  if (project) {
    return project.status === 'resolved' && project.runtime.kind !== 'wsl'
  }
  if (process.platform !== 'win32') {
    return true
  }
  if (scope.repo) {
    return false
  }
  const { shellOverride } = resolveLocalWindowsTerminalRuntimeOptions({
    projectRuntime: undefined,
    requestedShellOverride: undefined,
    settings: store.getSettings()
  })
  return !isWslShellName(shellOverride)
}

function refuse(message: string): never {
  throw new OrchestrationError('invalid_argument', message, { effectsApplied: false })
}

/** Resolve before creating a task or worktree, leaving placement and worker permission checks intact. */
export async function chooseWorkerLaunch(
  {
    runtime,
    orchestrationCaller
  }: { runtime: OrcaRuntimeService; orchestrationCaller?: OrchestrationEntryCaller },
  params: WorkerStartInput,
  permission: CoordinatorChatPermission | undefined,
  followUp: boolean
): Promise<WorkerStartInput> {
  const { fallbackSetup: first, secondFallbackSetup: second, ...start } = params
  if (!first && !second) {
    return params
  }
  const primary = BotAgentSetupSchema.safeParse({
    agent: params.agent,
    launch: { model: params.model }
  })
  if (
    !first ||
    !primary.success ||
    !params.model ||
    params.terminal ||
    params.on ||
    params.retryOf ||
    params.crossStoreParent ||
    params.adoptTaskId ||
    params.botOwner ||
    followUp ||
    !validFallbacks(primary.data, first, second)
  ) {
    refuse('Fallback needs a new local worker and distinct providers with explicit models.')
  }
  for (const setup of second ? [first, second] : [first]) {
    if (
      !setup.launch?.model ||
      Object.keys(setup.launch.options ?? {}).some((key) => key !== 'effort')
    ) {
      refuse('Set a fallback model and optionally its effort.')
    }
  }
  if (!(await workerUsesHostSubscriptions(runtime, params, orchestrationCaller))) {
    return start
  }
  const choice = chooseSubscription(runtime, primary.data, first, second)
  if (choice === 'primary') {
    return start
  }
  if (choice === 'defer') {
    refuse('Every approved worker subscription is spent. No worker started.')
  }
  if (
    !permission ||
    permission.mode === 'own' ||
    !agentChatPermissionModes(choice.agent)?.modes.includes(permission.mode)
  ) {
    refuse('The backup cannot inherit the coordinator permission mode.')
  }
  return {
    ...start,
    agent: choice.agent,
    model: choice.launch?.model,
    effort: choice.launch?.options?.effort
  }
}
