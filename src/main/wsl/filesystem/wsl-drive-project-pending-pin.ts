// An add waits for its new project's drive lookup before preparing the worktree root, so a project
// that ends up on Windows never has its root made in a distro (`wsl.exe` home, mkdir) first.
const pending = new Map<string, Promise<void>>()

export function trackNewDriveProjectPin(repoId: string, settled: Promise<void>): void {
  const tracked = settled
    .catch(() => {})
    .finally(() => {
      if (pending.get(repoId) === tracked) {
        pending.delete(repoId)
      }
    })
  pending.set(repoId, tracked)
}

/** Resolves once the drive lookup for `repoId`'s add has settled (bounded by its timeout); at once if none. */
export function newDriveProjectPinSettled(repoId: string): Promise<void> {
  return pending.get(repoId) ?? Promise.resolve()
}
