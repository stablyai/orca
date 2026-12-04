import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { findProjectWindowRepo } from '@/lib/workspace/creation/project-window-create-target'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  getWindowOwnershipSnapshot,
  isCreatedWorkspaceOwnedElsewhere,
  workspaceIdentityForRenderer,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../../shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

const AGENT_NOT_STARTED_OVERRIDE_TTL_MS = 5_000
const agentNotStartedToastTimestamps = new Map<WorkspaceIdentity, number>()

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
  readonly agentNotStarted: boolean
}): void {
  const { workspace, windowKey, agentNotStarted } = params
  const workspaceName = describeCreatedWorkspaceName(workspace)
  const { windowLabel, projectName } = describeTargetWindowLabel(windowKey)
  const ref = workspaceRefForRenderer(workspace)
  const title = translate('ownership.createdElsewhere.title', '{{name}} created in {{window}}', {
    name: workspaceName,
    window: windowLabel
  })
  const description = agentNotStarted
    ? translate(
        'ownership.createdElsewhere.agentNotStartedDescription',
        'The agent was not started. Start it in {{window}}.',
        { window: windowLabel }
      )
    : projectName
      ? translate(
          'ownership.createdElsewhere.projectDescription',
          '{{project}} lives in its own window.',
          { project: projectName }
        )
      : undefined
  const showToast = agentNotStarted ? toast.warning : toast
  showToast(title, {
    id: createdElsewhereToastId(workspace),
    description,
    action: {
      label: agentNotStarted
        ? translate('ownership.createdElsewhere.openWindow', 'Open {{window}}', {
            window: windowLabel
          })
        : translate('ownership.createdElsewhere.show', 'Show'),
      onClick: () => {
        void window.api?.ownership?.select(ref, { focus: true }).catch((error: unknown) => {
          console.warn('[ownership] Failed to show workspace created elsewhere:', error)
        })
      }
    }
  })
}

/**
 * Stopgap for REVIEW-56152 Finding 11: return true when a created workspace's owner is another
 * window, and when `agentNotStarted` is true upgrade the created-elsewhere toast (by shared id)
 * so the user sees the agent did not start and can jump straight to that window in one click.
 */
export function checkCreatedWorkspaceOwnedElsewhere(
  created: {
    readonly worktree: { readonly id: string; readonly hostId?: ExecutionHostId | null }
    readonly ownerWindowKey?: string | null
  },
  agentNotStarted: boolean,
  fallbackHostId?: ExecutionHostId | null
): boolean {
  const ownerWindowKey = created.ownerWindowKey
  if (!ownerWindowKey || !isCreatedWorkspaceOwnedElsewhere(ownerWindowKey)) {
    return false
  }
  if (agentNotStarted) {
    const workspace = workspaceIdentityForRenderer(
      created.worktree.id,
      created.worktree.hostId ?? fallbackHostId
    )
    agentNotStartedToastTimestamps.set(workspace, Date.now())
    showCreatedElsewhereToast({ workspace, windowKey: ownerWindowKey, agentNotStarted: true })
  }
  return true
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
      const overrideAt = agentNotStartedToastTimestamps.get(workspace)
      if (overrideAt !== undefined) {
        agentNotStartedToastTimestamps.delete(workspace)
        if (Date.now() - overrideAt <= AGENT_NOT_STARTED_OVERRIDE_TTL_MS) {
          return
        }
      }
      showCreatedElsewhereToast({ workspace, windowKey, agentNotStarted: false })
    })
  )
}
