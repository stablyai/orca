import { useSyncExternalStore } from 'react'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import type { WslMoveStayedWorkspace } from '../../../../shared/wsl-move/wsl-move-stayed-workspace'

let workspaces: readonly WslMoveStayedWorkspace[] = []
/** Notices closed by the user, until Orca restarts or there is something new to say. */
let closed: readonly WslMoveStayedWorkspace[] = []
let isFollowing = false
const listeners = new Set<() => void>()

const publish = (): void => listeners.forEach((listener) => listener())

/** One subscription for the window's lifetime, from the first workspace drawn. */
function follow(): void {
  if (isFollowing) {
    return
  }
  isFollowing = true
  let isPushed = false
  const take = (next: readonly WslMoveStayedWorkspace[]): void => {
    workspaces = next
    publish()
  }
  window.api.wslMove.onStayedWorkspaces((next) => {
    isPushed = true
    take(next)
  })
  void window.api.wslMove
    .listStayedWorkspaces()
    .then((listed) => {
      if (!isPushed && listed.length > 0) {
        take(listed)
      }
    })
    .catch(() => {})
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  follow()
  return () => listeners.delete(listener)
}

export function closeStayedWorkspaceNotice(workspace: WslMoveStayedWorkspace): void {
  closed = [...closed, workspace]
  publish()
}

const isSame = (a: WslMoveStayedWorkspace, b: WslMoveStayedWorkspace): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

export function useStayedWorkspace(
  worktreeId: string | null | undefined,
  { withClosed }: { withClosed: boolean }
): WslMoveStayedWorkspace | null {
  const known = useSyncExternalStore(subscribe, () => workspaces)
  const hidden = useSyncExternalStore(subscribe, () => closed)
  const named = known.filter((workspace) => workspace.worktreeId === worktreeId)
  const environmentId = useWorkspaceRuntimeEnvironmentId(named.length > 0 ? worktreeId : null)
  const own = named.find((workspace) => workspace.environmentId === environmentId) ?? null
  return own && !withClosed && hidden.some((other) => isSame(other, own)) ? null : own
}
