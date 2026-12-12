import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

type ParentSessionPtyFields = Pick<
  RuntimePtyWorktreeRecord,
  'parentSessionId' | 'parentSessionTitle' | 'parentSessionKeepOpen'
>

const pendingDesktopParentSessionByTabId = new Map<
  string,
  { parentSessionId: string; parentSessionTitle?: string; parentSessionKeepOpen?: true }
>()

export function applyParentSessionToPtyRecord(
  pty: ParentSessionPtyFields,
  opts: { parentSessionId?: string; parentSessionTitle?: string; parentSessionKeepOpen?: true }
): void {
  if (opts.parentSessionId) {
    pty.parentSessionId = opts.parentSessionId
  }
  if (opts.parentSessionTitle) {
    pty.parentSessionTitle = opts.parentSessionTitle
  }
  if (opts.parentSessionKeepOpen) {
    pty.parentSessionKeepOpen = true
  }
}

export function rememberPendingDesktopParentSession(
  tabId: string,
  opts: { parentSessionId?: string; parentSessionTitle?: string; parentSessionKeepOpen?: true }
): void {
  if (!opts.parentSessionId) {
    return
  }
  pendingDesktopParentSessionByTabId.set(tabId, {
    parentSessionId: opts.parentSessionId,
    ...(opts.parentSessionTitle ? { parentSessionTitle: opts.parentSessionTitle } : {}),
    ...(opts.parentSessionKeepOpen ? { parentSessionKeepOpen: true as const } : {})
  })
}

export function hydratePtyParentSession(
  pty: ParentSessionPtyFields,
  session: Pick<WorkspaceSessionState, 'tabsByWorktree'> | null | undefined,
  worktreeId: string,
  tabId: string | null | undefined
): void {
  if (pty.parentSessionId || !tabId) {
    return
  }
  const pending = pendingDesktopParentSessionByTabId.get(tabId)
  if (pending) {
    applyParentSessionToPtyRecord(pty, pending)
    pendingDesktopParentSessionByTabId.delete(tabId)
    return
  }
  const savedTab = session?.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
  if (savedTab?.parentSessionId) {
    applyParentSessionToPtyRecord(pty, {
      parentSessionId: savedTab.parentSessionId,
      ...(savedTab.parentSessionTitle ? { parentSessionTitle: savedTab.parentSessionTitle } : {}),
      ...(savedTab.parentSessionKeepOpen ? { parentSessionKeepOpen: true as const } : {})
    })
  }
}

export function inheritParentSessionFromSource(
  targetPty: ParentSessionPtyFields,
  sourcePty: ParentSessionPtyFields | null | undefined,
  session: Pick<WorkspaceSessionState, 'tabsByWorktree'> | null | undefined,
  worktreeId: string,
  tabId: string | null | undefined
): void {
  if (targetPty.parentSessionId) {
    return
  }
  if (sourcePty?.parentSessionId) {
    applyParentSessionToPtyRecord(targetPty, {
      parentSessionId: sourcePty.parentSessionId,
      ...(sourcePty.parentSessionTitle ? { parentSessionTitle: sourcePty.parentSessionTitle } : {}),
      ...(sourcePty.parentSessionKeepOpen ? { parentSessionKeepOpen: true as const } : {})
    })
    return
  }
  hydratePtyParentSession(targetPty, session, worktreeId, tabId)
}
