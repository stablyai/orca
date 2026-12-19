const CHOICE_LIMIT = 5

/** Workspaces named after a ticket: in the name, branch or folder, so DEMO-1 never takes DEMO-10's. */
export function matchWorkspaces(ticketId, workspaces) {
  const escaped = ticketId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const named = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i')
  return workspaces.filter(({ name, branch, path }) =>
    [name, branch, path.split(/[\\/]/).findLast(Boolean)].some(
      (value) => value && named.test(value)
    )
  )
}

export function registerWorktree(orca) {
  orca.panels.handle('open-worktree', async (input) => {
    const ticketId = typeof input?.id === 'string' ? input.id.trim() : ''
    let workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId : ''
    try {
      if (!workspaceId) {
        if (!ticketId) {
          return { status: 'none' }
        }
        const { workspaces } = await orca.host.call('workspace.list')
        const matches = matchWorkspaces(ticketId, workspaces)
        if (matches.length !== 1) {
          return matches.length === 0
            ? { status: 'none' }
            : {
                status: 'choose',
                choices: matches.slice(0, CHOICE_LIMIT).map((match) => ({
                  workspaceId: match.id,
                  label: match.project ? `${match.project}: ${match.name}` : match.name
                }))
              }
        }
        workspaceId = matches[0].id
      }
      await orca.host.call('workspace.open', { workspaceId })
      if (input?.reveal === true) {
        // Despite its name the action only reveals; failing it must not report the open as failed.
        await orca.host
          .call('commands.run', { action: 'sidebar.sourceControl.toggle' })
          .catch(() => {})
      }
      return { status: 'opened' }
    } catch {
      return { status: 'failed' }
    }
  })
}
