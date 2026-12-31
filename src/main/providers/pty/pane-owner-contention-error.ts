export class PaneOwnerContentionError extends Error {
  constructor() {
    super('terminal_pane_owner_changed')
  }
}
