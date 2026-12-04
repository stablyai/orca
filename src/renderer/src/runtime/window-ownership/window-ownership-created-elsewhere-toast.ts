import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { findProjectWindowRepo } from '@/lib/workspace/creation/project-window-create-target'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  isCreatedWorkspaceOwnedElsewhere,
  ownerWindowKeyOfProject,
  ownerWindowKeyOfWorkspace,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipAgentLaunchPayload,
  OwnershipAgentLaunchResult
} from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

const LAUNCH_FAILURE_OVERRIDE_TTL_MS = 5_000
const launchFailureToastTimestamps = new Map<WorkspaceIdentity, number>()

export type CreatedWorkspaceOtherOwner = {
  readonly workspace: WorkspaceIdentity
  readonly ref: WindowWorkspaceRef
  readonly ownerWindowKey: string
}

function createdElsewhereToastId(workspace: WorkspaceIdentity): string {
  return `ownership-created-elsewhere:${workspace}`
}

function describeTargetWindowLabel(windowKey: string): {
  readonly windowLabel: string
  readonly projectName: string | null
} {
  const snapshot = getWindowOwnershipSnapshot()
  const windowLabel = formatWindowLabel(windowKey, snapshot)
  if (windowKey === MAIN_WINDOW_KEY) {
    return { windowLabel, projectName: null }
  }
  const entry = snapshot.claims.find((item) => item.windowKey === windowKey)
  const primary = entry?.claims[0]
  let projectName: string | null = null
  if (primary?.kind === 'project') {
    const repo = findProjectWindowRepo(useAppStore.getState().repos, primary)
    projectName = repo?.displayName ?? primary.repoId
  }
  return { windowLabel, projectName }
}

function describeCreatedWorkspaceName(workspaceIdentity: string): string {
  const worktreeId = getWorktreeIdFromHostIdentity(workspaceIdentity)
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceIdentity)
  const state = useAppStore.getState()
  const known = state.getKnownWorktreeById(worktreeId, hostId ?? undefined)
  if (known) {
    return known.displayName || known.branch.replace(/^refs\/heads\//, '') || worktreeId
  }
  const suffix = worktreeId.includes('::') ? worktreeId.split('::').pop() : worktreeId
  const lastSegment = suffix?.split(/[\\/]/).findLast(Boolean)
  return lastSegment || worktreeId
}

function showCreatedElsewhereToast(params: {
  readonly workspace: WorkspaceIdentity
  readonly windowKey: string
}): void {
  const { workspace, windowKey } = params
  const workspaceName = describeCreatedWorkspaceName(workspace)
  const { windowLabel, projectName } = describeTargetWindowLabel(windowKey)
  const ref = workspaceRefForRenderer(workspace)
  const title = translate('ownership.createdElsewhere.title', '{{name}} created in {{window}}', {
    name: workspaceName,
    window: windowLabel
  })
  const description = projectName
    ? translate(
        'ownership.createdElsewhere.projectDescription',
        '{{project}} lives in its own window.',
        { project: projectName }
      )
    : undefined
  toast(title, {
    id: createdElsewhereToastId(workspace),
    description,
    action: {
      label: translate('ownership.createdElsewhere.show', 'Show'),
      onClick: () => {
        void window.api?.ownership?.select(ref, { focus: true }).catch((error: unknown) => {
          console.warn('[ownership] Failed to show workspace created elsewhere:', error)
        })
      }
    }
  })
}

export function showCreatedElsewhereAgentLaunchFailedToast(params: {
  readonly workspace: WorkspaceIdentity
  readonly windowKey: string
  readonly message?: string
}): void {
  const { workspace, windowKey, message } = params
  launchFailureToastTimestamps.set(workspace, Date.now())
  const workspaceName = describeCreatedWorkspaceName(workspace)
  const { windowLabel } = describeTargetWindowLabel(windowKey)
  const ref = workspaceRefForRenderer(workspace)
  const title = translate(
    'ownership.createdElsewhere.agentLaunchFailedTitle',
    'Could not start agent in {{window}}',
    { window: windowLabel }
  )
  const description = message
    ? translate(
        'ownership.createdElsewhere.agentLaunchFailedWithReason',
        '{{name}} was created, but the agent did not start: {{reason}}',
        { name: workspaceName, reason: message }
      )
    : translate(
        'ownership.createdElsewhere.agentLaunchFailedDescription',
        '{{name}} was created, but the agent did not start. Open it to start the agent manually.',
        { name: workspaceName }
      )
  toast.error(title, {
    id: createdElsewhereToastId(workspace),
    description,
    action: {
      label: translate('ownership.createdElsewhere.openWindow', 'Open {{window}}', {
        window: windowLabel
      }),
      onClick: () => {
        void window.api?.ownership?.select(ref, { focus: true }).catch((error: unknown) => {
          console.warn('[ownership] Failed to open workspace after launch failure:', error)
        })
      }
    }
  })
}

/** Return target ownership metadata when a newly created workspace belongs to another window. */
export function resolveCreatedWorkspaceOtherOwner(
  created: {
    readonly worktree: {
      readonly id: string
      readonly hostId?: ExecutionHostId | null
      readonly repoId?: string
    }
    readonly ownerWindowKey?: string | null
  },
  fallbackHostId?: ExecutionHostId | null,
  options?: { readonly repoId?: string; readonly hasParentWorktree?: boolean }
): CreatedWorkspaceOtherOwner | null {
  const hostId = created.worktree.hostId ?? fallbackHostId
  const ref = workspaceRefForRenderer(created.worktree.id, hostId)
  const workspace = workspaceIdentityOf(ref.hostId, ref.workspaceKey)
  let ownerWindowKey = created.ownerWindowKey ?? null
  if (!ownerWindowKey) {
    // Paired-server creates do not return desktop ownerWindowKey; resolve from local ownership snapshot.
    const snapshot = getWindowOwnershipSnapshot()
    if (snapshot.claims.length > 0) {
      const wsOwner = ownerWindowKeyOfWorkspace(ref.workspaceKey, ref.hostId, snapshot)
      if (wsOwner !== MAIN_WINDOW_KEY) {
        ownerWindowKey = wsOwner
      } else if (!options?.hasParentWorktree) {
        const repoId = options?.repoId ?? created.worktree.repoId
        if (repoId) {
          const projectOwner = ownerWindowKeyOfProject(ref.hostId, repoId, snapshot)
          if (projectOwner !== MAIN_WINDOW_KEY) {
            ownerWindowKey = projectOwner
          }
        }
      }
    }
  }
  if (!ownerWindowKey || !isCreatedWorkspaceOwnedElsewhere(ownerWindowKey)) {
    return null
  }
  return { workspace, ref, ownerWindowKey }
}

/** Route a newly created workspace's agent launch to its owning window and surface failures visibly. */
export async function dispatchCreatedWorkspaceAgentLaunch(params: {
  readonly requestId: string
  readonly target: CreatedWorkspaceOtherOwner
  readonly payload: OwnershipAgentLaunchPayload
}): Promise<OwnershipAgentLaunchResult> {
  const launchAgent = typeof window !== 'undefined' ? window.api?.ownership?.launchAgent : undefined
  if (!launchAgent) {
    const message = 'Cross-window agent launch is unavailable.'
    showCreatedElsewhereAgentLaunchFailedToast({
      workspace: params.target.workspace,
      windowKey: params.target.ownerWindowKey,
      message
    })
    return {
      ok: false,
      code: 'owner_unavailable',
      windowKey: params.target.ownerWindowKey,
      message
    }
  }
  try {
    const result = await launchAgent({
      requestId: params.requestId,
      workspace: params.target.ref,
      payload: params.payload
    })
    if (result.ok) {
      if (result.windowKey === currentWindowKey()) {
        // Ownership returned to this window during hand-off; dismiss any stale "created in Window N" toast.
        toast.dismiss(createdElsewhereToastId(params.target.workspace))
      }
      return result
    }
    showCreatedElsewhereAgentLaunchFailedToast({
      workspace: params.target.workspace,
      windowKey: result.windowKey ?? params.target.ownerWindowKey,
      message: result.message
    })
    return result
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to start agent in owner window.'
    showCreatedElsewhereAgentLaunchFailedToast({
      workspace: params.target.workspace,
      windowKey: params.target.ownerWindowKey,
      message
    })
    return {
      ok: false,
      code: 'launch_failed',
      windowKey: params.target.ownerWindowKey,
      message
    }
  }
}

/** Notify the creator window (or main, for CLI/agents) when a newly created workspace joins another window (N6, W7). */
export function installWindowOwnershipCreatedElsewhereToast(unsubs: (() => void)[]): void {
  const onCreatedElsewhere =
    typeof window !== 'undefined' ? window.api?.ownership?.onCreatedElsewhere : undefined
  if (!onCreatedElsewhere) {
    return
  }
  unsubs.push(
    onCreatedElsewhere(({ workspace, windowKey }) => {
      const failedAt = launchFailureToastTimestamps.get(workspace)
      if (failedAt !== undefined) {
        launchFailureToastTimestamps.delete(workspace)
        if (Date.now() - failedAt <= LAUNCH_FAILURE_OVERRIDE_TTL_MS) {
          return
        }
      }
      showCreatedElsewhereToast({ workspace, windowKey })
    })
  )
}
