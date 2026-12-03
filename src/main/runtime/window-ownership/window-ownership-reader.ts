import type {
  WindowOwnershipSnapshot,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'

/** Read slice of the §9 WindowOwnership service used by routing. */
export type WindowOwnershipReader = {
  ownerOf(ws: WorkspaceIdentity): string
  claimsSnapshot(): WindowOwnershipSnapshot
  hasNonMainOwners?(): boolean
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
