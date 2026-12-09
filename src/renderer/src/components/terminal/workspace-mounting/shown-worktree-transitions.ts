type ShownWorktreeInputs = {
  activeView: string
  renderedActiveWorktreeId: string | null
  shownWorktreeIds: ReadonlySet<string>
}

/** Marks every workspace whose on-screen state may have changed: the active one or any grid cell. */
export function addShownWorktreeTransitions(
  dirty: Set<string>,
  previous: ShownWorktreeInputs,
  current: ShownWorktreeInputs
): void {
  if (
    previous.activeView === current.activeView &&
    previous.renderedActiveWorktreeId === current.renderedActiveWorktreeId &&
    previous.shownWorktreeIds === current.shownWorktreeIds
  ) {
    return
  }
  for (const id of [
    previous.renderedActiveWorktreeId,
    current.renderedActiveWorktreeId,
    ...previous.shownWorktreeIds,
    ...current.shownWorktreeIds
  ]) {
    if (id) {
      dirty.add(id)
    }
  }
}
