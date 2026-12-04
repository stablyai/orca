export type RevealTimers = {
  cancelRevealTimers: () => void
  cancelRevealScroll: () => void
}

export type FileExplorerRevealGenerations = {
  /** Tree identity changed: worktree, workspace or display root, including a hide. */
  onContextChange: () => void
  /** A request's own clear keeps its scroll; a new request aborts the old one. */
  onRequestChange: (request: unknown) => void
  expandToken: () => number
  isExpandCurrent: (token: number) => boolean
  scrollToken: () => number
  isScrollCurrent: (token: number) => boolean
}

export function createRevealGenerations(): FileExplorerRevealGenerations {
  let expand = 0
  let scroll = 0
  return {
    onContextChange: () => {
      expand++
      scroll++
    },
    onRequestChange: (request) => {
      expand++
      if (request !== null) {
        scroll++
      }
    },
    expandToken: () => expand,
    isExpandCurrent: (token) => token === expand,
    scrollToken: () => scroll,
    isScrollCurrent: (token) => token === scroll
  }
}
