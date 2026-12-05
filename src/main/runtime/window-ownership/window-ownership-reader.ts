import type {
  WindowOwnershipSnapshot,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'

/** Read slice of the §9 WindowOwnership service used by routing. */
export type WindowOwnershipReader = {
  ownerOf(ws: WorkspaceIdentity): string
  claimsSnapshot(): WindowOwnershipSnapshot
  hasNonMainOwners?(): boolean
  /** Stage 2: a split workspace's tabs, PTYs and browser pages may be drawn by a tab window. */
  readonly groups?: {
    ownerOfTab(ws: WorkspaceIdentity, tabId: string): string
    ownerOfPty(ptyId: string): string | undefined
    ownerOfBrowserPage(ws: WorkspaceIdentity, browserPageId: string): string
  }
}

let activeReader: WindowOwnershipReader | null = null

/** Wire the live §9 ownership service when installed; pass null on dispose. */
export function setWindowOwnershipReader(reader: WindowOwnershipReader | null): void {
  activeReader = reader
}

export function getWindowOwnershipReader(): WindowOwnershipReader | null {
  return activeReader
}

function requireWindowOwnershipReader(): WindowOwnershipReader {
  if (!activeReader) {
    throw new Error('WindowOwnershipReader is not wired')
  }
  return activeReader
}

export function ownerOfWorkspace(ws: WorkspaceIdentity): string {
  return requireWindowOwnershipReader().ownerOf(ws)
}

/** R4: the window drawing a tab, when the caller knows the tab; else the workspace's owner. */
export function ownerOfWorkspaceTab(
  ws: WorkspaceIdentity,
  tabId: string | null | undefined
): string {
  const reader = requireWindowOwnershipReader()
  return tabId && reader.groups ? reader.groups.ownerOfTab(ws, tabId) : reader.ownerOf(ws)
}

export function ownerOfWorkspaceBrowserPage(ws: WorkspaceIdentity, browserPageId: string): string {
  const reader = requireWindowOwnershipReader()
  return reader.groups ? reader.groups.ownerOfBrowserPage(ws, browserPageId) : reader.ownerOf(ws)
}

export function ownerOfBoundPty(ptyId: string): string | undefined {
  return activeReader?.groups?.ownerOfPty(ptyId)
}

export function windowOwnershipSnapshot(): WindowOwnershipSnapshot {
  return requireWindowOwnershipReader().claimsSnapshot()
}

export function hasNonMainWorkspaceOwners(): boolean {
  const reader = requireWindowOwnershipReader()
  if (typeof reader.hasNonMainOwners === 'function') {
    return reader.hasNonMainOwners()
  }
  return Object.keys(reader.claimsSnapshot().ownerByWorkspace).length > 0
}
