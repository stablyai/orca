type Pane = { worktreeId: string; paneKey: string; terminalHandle?: string; ptyId?: string }

// A new navigation or drawer dismissal also invalidates an in-flight confirmation.
export function createItemSessionLookup() {
  let revision = 0
  return {
    cancel() {
      revision++
    },
    async confirm(locate: () => Promise<Pane | null | undefined>, connected: () => boolean) {
      const ticket = ++revision
      const current = () => ticket === revision && connected()
      const first = await locate()
      if (!current()) {
        return undefined
      }
      if (!first) {
        return null
      }
      const pane = await locate()
      if (!current()) {
        return undefined
      }
      return pane?.worktreeId === first.worktreeId &&
        pane.paneKey === first.paneKey &&
        pane.terminalHandle === first.terminalHandle &&
        pane.ptyId === first.ptyId
        ? pane
        : null
    }
  }
}
