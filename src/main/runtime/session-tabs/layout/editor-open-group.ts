import type { SessionTabListsDeps } from '../publication/session-tab-lists-contract'

/** The tab group a file opened in this workspace goes to: the one its client looks at, else the saved one. */
export function editorOpenGroup(
  { window, host, sessions }: Pick<SessionTabListsDeps, 'window' | 'host' | 'sessions'>,
  worktreeId: string
): string | undefined {
  const { graphAuthority } = window
  return graphAuthority.publishers.views.groupFor(
    worktreeId,
    graphAuthority.hasHostWindow(),
    () => {
      const hostId = sessions.findSessionHostId(worktreeId)
      const saved = hostId ? host.store?.getWorkspaceSession?.(hostId) : undefined
      return saved?.activeGroupIdByWorktree?.[worktreeId]
    }
  )
}
