import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { findProjectWindowRepo } from '@/lib/workspace/creation/project-window-create-target'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  getWindowOwnershipSnapshot,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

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

/** Notify the creator window (or main, for CLI/agents) when a newly created workspace joins another window (N6, W7). */
export function installWindowOwnershipCreatedElsewhereToast(unsubs: (() => void)[]): void {
  const onCreatedElsewhere =
    typeof window !== 'undefined' ? window.api?.ownership?.onCreatedElsewhere : undefined
  if (!onCreatedElsewhere) {
    return
  }
  unsubs.push(
    onCreatedElsewhere(({ workspace, windowKey }) => {
      const workspaceName = describeCreatedWorkspaceName(workspace)
      const { windowLabel, projectName } = describeTargetWindowLabel(windowKey)
      const ref = workspaceRefForRenderer(workspace)
      toast(
        translate('ownership.createdElsewhere.title', '{{name}} created in {{window}}', {
          name: workspaceName,
          window: windowLabel
        }),
        {
          description: projectName
            ? translate(
                'ownership.createdElsewhere.projectDescription',
                '{{project}} lives in its own window.',
                { project: projectName }
              )
            : undefined,
          action: {
            label: translate('ownership.createdElsewhere.show', 'Show'),
            onClick: () => {
              void window.api?.ownership?.select(ref, { focus: true }).catch((error: unknown) => {
                console.warn('[ownership] Failed to show workspace created elsewhere:', error)
              })
            }
          }
        }
      )
    })
  )
}
