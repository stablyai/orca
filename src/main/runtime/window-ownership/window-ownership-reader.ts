import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'

/** Read slice of the §9 WindowOwnership service used by routing and per-window viewers. */
export type WindowOwnershipReader = {
  ownerOf(ws: WorkspaceIdentity): string
  claimsSnapshot(): WindowOwnershipSnapshot
}

const DEFAULT_SNAPSHOT: WindowOwnershipSnapshot = {
  claims: [],
  ownerByWorkspace: {}
}

const DEFAULT_WINDOW_OWNERSHIP_READER: WindowOwnershipReader = {
  ownerOf: () => MAIN_WINDOW_KEY,
  claimsSnapshot: () => DEFAULT_SNAPSHOT
}

let activeReader: WindowOwnershipReader = DEFAULT_WINDOW_OWNERSHIP_READER

/** Wire the live §9 ownership service when installed; pass null to restore the single-window default. */
export function setWindowOwnershipReader(reader: WindowOwnershipReader | null): void {
  activeReader = reader ?? DEFAULT_WINDOW_OWNERSHIP_READER
}

export function getWindowOwnershipReader(): WindowOwnershipReader {
  return activeReader
}

export function ownerOfWorkspace(ws: WorkspaceIdentity): string {
  return activeReader.ownerOf(ws)
}

export function windowOwnershipSnapshot(): WindowOwnershipSnapshot {
  return activeReader.claimsSnapshot()
}
