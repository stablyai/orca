import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  getWindowOwnershipSnapshot,
  windowNumberForWindowKey,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

function describeTargetWindowLabel(windowKey: string): {
  readonly windowLabel: string
  readonly projectName: string | null
} {
  if (windowKey === MAIN_WINDOW_KEY) {
    return {
      windowLabel: translate('sidebar.windowMenu.mainWindow', 'Main Window'),
      projectName: null
    }
  }
  const snapshot = getWindowOwnershipSnapshot()
  const entry = snapshot.claims.find((item) => item.windowKey === windowKey)
  const primary = entry?.claims[0]
  let projectName: string | null = null
  if (primary?.kind === 'project') {
    const repos = useAppStore.getState().repos
    const repo =
      repos.find((r) => r.id === primary.repoId && getRepoExecutionHostId(r) === primary.hostId) ??
      repos.find((r) => r.id === primary.repoId)
    projectName = repo?.displayName ?? primary.repoId
  }
  const windowNumber = windowNumberForWindowKey(windowKey, snapshot)
  const windowLabel =
    windowNumber !== null
      ? translate('sidebar.projectWindow.markerWindow', 'Window {{number}}', {
          number: windowNumber
        })
      : (projectName ?? translate('sidebar.projectWindow.markerOtherWindow', 'Other window'))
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
