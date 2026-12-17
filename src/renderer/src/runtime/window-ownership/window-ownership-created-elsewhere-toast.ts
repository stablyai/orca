import { toast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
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
  OwnershipAgentLaunchFailureCode,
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
  const claims = snapshot.claims.find((item) => item.windowKey === windowKey)?.claims ?? []
  const primary = claims[0]
  let projectName: string | null = null
  // A window holding a whole project group is not one project's own window: its label is enough.
  if (primary?.kind === 'project' && claims.filter((c) => c.kind === 'project').length === 1) {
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

function openWorkspaceInOwnerWindow(ref: WindowWorkspaceRef, context: string): void {
  void window.api?.ownership?.select(ref, { focus: true }).catch((error: unknown) => {
    console.warn(`[ownership] Failed to ${context}:`, error)
  })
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
      onClick: () => openWorkspaceInOwnerWindow(ref, 'show workspace created elsewhere')
    }
  })
}

export function showCreatedElsewhereAgentLaunchFailedToast(params: {
  readonly workspace: WorkspaceIdentity
  readonly windowKey: string
  readonly code?: OwnershipAgentLaunchFailureCode
  readonly message?: string
  readonly recoverablePrompt?: string
}): void {
  const { workspace, windowKey, code, message } = params
  const recoverablePrompt = params.recoverablePrompt?.trim() ? params.recoverablePrompt : undefined
  launchFailureToastTimestamps.set(workspace, Date.now())
  const workspaceName = describeCreatedWorkspaceName(workspace)
  const { windowLabel } = describeTargetWindowLabel(windowKey)
  const ref = workspaceRefForRenderer(workspace)
  const isTimeout = code === 'timeout'
  const title = isTimeout
    ? translate(
        'ownership.createdElsewhere.agentLaunchTimedOutTitle',
        'Timed out waiting for {{window}}',
        { window: windowLabel }
      )
    : translate(
        'ownership.createdElsewhere.agentLaunchFailedTitle',
        'Could not start agent in {{window}}',
        { window: windowLabel }
      )
  const description = isTimeout
    ? translate(
        'ownership.createdElsewhere.agentLaunchTimedOutDescription',
        '{{name}} was created, but {{window}} did not confirm the agent started. Open {{window}} to check before starting it again.',
        { name: workspaceName, window: windowLabel }
      )
    : message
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
  const copyRecoverablePrompt = (): void => {
    if (!recoverablePrompt) {
      return
    }
    void window.api?.ui
      ?.writeTerminalClipboardText(recoverablePrompt)
      .then(() =>
        toast.success(
          translate('ownership.createdElsewhere.promptCopied', 'Prompt copied to clipboard')
        )
      )
      .catch((error: unknown) =>
        console.warn('[ownership] Failed to copy prompt after launch failure:', error)
      )
  }
  const notify = isTimeout ? toast.warning : toast.error
  notify(title, {
    id: createdElsewhereToastId(workspace),
    description,
    ...(recoverablePrompt
      ? {
          duration: Number.POSITIVE_INFINITY,
          classNames: TRAILING_ACTIONS_CLASS_NAMES,
          cancel: {
            label: translate('ownership.createdElsewhere.copyPrompt', 'Copy prompt'),
            onClick: copyRecoverablePrompt
          }
        }
      : {}),
    action: {
      label: translate('ownership.createdElsewhere.openWindow', 'Open {{window}}', {
        window: windowLabel
      }),
      onClick: () => openWorkspaceInOwnerWindow(ref, 'open workspace after launch failure')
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
  readonly recoverablePrompt?: string | (() => string | undefined)
}): Promise<OwnershipAgentLaunchResult> {
  const fail = (
    code: OwnershipAgentLaunchFailureCode,
    message: string | undefined,
    windowKey = params.target.ownerWindowKey
  ): OwnershipAgentLaunchResult => {
    const recoverablePrompt =
      typeof params.recoverablePrompt === 'function'
        ? params.recoverablePrompt()
        : params.recoverablePrompt
    showCreatedElsewhereAgentLaunchFailedToast({
      workspace: params.target.workspace,
      windowKey,
      code,
      message,
      recoverablePrompt
    })
    return { ok: false, code, windowKey, message }
  }
  const launchAgent = typeof window !== 'undefined' ? window.api?.ownership?.launchAgent : undefined
  if (!launchAgent) {
    return fail(
      'owner_unavailable',
      translate(
        'ownership.createdElsewhere.launchUnavailable',
        'Cross-window agent launch is unavailable.'
      )
    )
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
    return fail(result.code, result.message, result.windowKey ?? params.target.ownerWindowKey)
  } catch (error) {
    return fail(
      'launch_failed',
      error instanceof Error
        ? error.message
        : translate(
            'ownership.createdElsewhere.launchFailedFallback',
            'Failed to start agent in owner window.'
          )
    )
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
