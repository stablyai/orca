import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { settleAgentTabLaunch } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { directLaunchSurfaceRequest } from '@/lib/workspace/creation/work-item/launch-work-item-direct-preflight'
import '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { reportAgentWorkspaceActivation } from '@/lib/workspace/activation/worktree-activation-outcome'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { resolveRepoWorktreeLaunchPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { LaunchSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { getRepoMainWorktreeId } from '../../../../../../shared/worktree/id'

/** The one owner of when the composer may offer, and apply, the main-checkout start. */
export function canStartInMainCheckout(input: {
  selectedRepoIsGit: boolean
  isProjectGroupTarget: boolean
  ephemeralVmRecipeId: string | null
  repoTargetKind: string | undefined
}): boolean {
  return (
    input.selectedRepoIsGit &&
    !input.isProjectGroupTarget &&
    !input.ephemeralVmRecipeId &&
    input.repoTargetKind !== 'environment'
  )
}

/** Reveals the project's existing main checkout and starts the agent there; never creates a worktree. */
export function startInMainCheckout({
  repo,
  executionHostId,
  agent,
  prompt,
  promptDelivery,
  launchSource,
  launchChoice,
  launchInputs
}: {
  repo: Repo
  executionHostId?: ExecutionHostId
  agent: TuiAgent | null
  prompt: string
  promptDelivery: 'auto-submit' | 'draft'
  launchSource: LaunchSource
  launchChoice?: Parameters<typeof directLaunchSurfaceRequest>[0]
  launchInputs?: WorktreeCreationRequest['launchInputs']
}): { settled: Promise<boolean> } | null {
  const store = useAppStore.getState()
  const worktreeId = getRepoMainWorktreeId(repo)
  // Why: one worktree id can exist on two hosts, so match the composer's host.
  const mainWorktree = selectWorktreesByRepo(store)[repo.id]?.find(
    (worktree) =>
      worktree.id === worktreeId &&
      worktree.isMainWorktree &&
      (!executionHostId || worktreeOwnerHostIds(worktree).includes(executionHostId))
  )
  const missingMessage = translate(
    'auto.lib.startInMainCheckout.missing',
    'Unable to find the main checkout for this project.'
  )
  if (!mainWorktree) {
    toast.error(missingMessage)
    return null
  }

  if (!agent) {
    const revealed = activateAndRevealWorktreeWithOutcome(worktreeId, { executionHostId })
    if ('opened' in revealed) {
      return { settled: Promise.resolve(true) }
    }
    if (!revealed.refused.failureNotified) {
      toast.error(missingMessage)
    }
    return null
  }

  // Why: the agent runs on the checkout's execution host, so its OS decides prompt quoting.
  const launchPlatform = resolveRepoWorktreeLaunchPlatform(
    store,
    readRuntimeStatuses(),
    repo,
    mainWorktree
  )
  const result = launchAgentInNewTabWithOutcome({
    ...launchInputs,
    requestId: createNonSecureContextUuid(),
    agent,
    worktreeId,
    groupId: worktreeId,
    ...(executionHostId ? { workspaceExecutionHostId: executionHostId } : {}),
    prompt,
    promptDelivery,
    launchPlatform,
    launchSource,
    ...directLaunchSurfaceRequest(launchChoice),
    beforeSurfaceOpen: () => {
      // Why: the launcher owns the initial surface, so revealing must not seed a sibling shell.
      const revealed = activateAndRevealWorktreeWithOutcome(worktreeId, {
        executionHostId,
        providesInitialSurface: true
      })
      return reportAgentWorkspaceActivation(revealed, agent, missingMessage)
    }
  })
  if (!result || 'refused' in result) {
    return null
  }
  if (result.surface.kind === 'local-terminal') {
    focusTerminalTabSurface(result.surface.tabId)
  }
  // Why: wait only for the surface to open; prompt delivery reports its own failures.
  const settled = settleAgentTabLaunch(result)
    .then((settlement) => settlement.kind === 'terminal' || settlement.kind === 'structured')
    .catch(() => false)
  return { settled }
}
