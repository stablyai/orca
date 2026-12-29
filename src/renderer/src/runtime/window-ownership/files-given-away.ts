// Files whose tab this window handed to another one, until its frames show the move: it may miss that frame, and a text discarded there must not come back here.

import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'

type GivenFile = { readonly workspace: WorkspaceIdentity; readonly filePath: string }

const givenByTransferId = new Map<string, readonly GivenFile[]>()

export function noteFilesGivenAway(transferId: string, files: readonly GivenFile[]): void {
  if (files.length > 0) {
    givenByTransferId.set(transferId, files)
  }
}

/** The move did not happen. */
export function takeBackGivenFiles(transferId: string): void {
  givenByTransferId.delete(transferId)
}

export function isFileGivenAway(workspace: WorkspaceIdentity, filePath: string): boolean {
  return [...givenByTransferId.values()].some((files) =>
    files.some((file) => file.workspace === workspace && file.filePath === filePath)
  )
}

/** From here on the frames tell where these files are. */
export function settleGivenFiles(
  workspaceKeys: Iterable<string>,
  /** Null for a workspace of another source's frames. */
  identityOf: (workspaceKey: string) => WorkspaceIdentity | null,
  isSettled: (workspaceKey: string, filePath: string) => boolean
): void {
  if (givenByTransferId.size === 0) {
    return
  }
  for (const key of workspaceKeys) {
    const workspace = identityOf(key)
    for (const [transferId, files] of givenByTransferId) {
      const left = files.filter(
        (file) => file.workspace !== workspace || !isSettled(key, file.filePath)
      )
      if (left.length === 0) {
        givenByTransferId.delete(transferId)
      } else if (left.length < files.length) {
        givenByTransferId.set(transferId, left)
      }
    }
  }
}
