import type { HostScreenState } from '../use-host-screen-state'

export type FetchWorktreesOptions = {
  allowDuringModal?: boolean
  serverRows?: boolean
}

/** An open sheet covers the action error's toast, so it must stay until the sheet closes. */
export function sheetHidesActionNotice(
  state: Pick<HostScreenState, 'showWorkspaceOptions' | 'actionTarget' | 'showNewWorktree'>
): boolean {
  return state.showWorkspaceOptions || state.actionTarget !== null || state.showNewWorktree
}
