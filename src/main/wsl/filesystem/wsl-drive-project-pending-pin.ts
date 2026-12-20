// An add waits for its new project's drive lookup before preparing the worktree root, so a project
// that ends up on Windows never has its root made in a distro (`wsl.exe` home, mkdir) first.
const pending = new Map<string, Promise<void>>()

/** The longest an add waits; the lookup's own PowerShell timeout is the same. */
export const NEW_DRIVE_PIN_WAIT_MS = 5_000

export function trackNewDriveProjectPin(repoId: string, settled: Promise<void>): void {
  const tracked = settled
    .catch((error: unknown) => console.debug('[wsl] New drive project lookup failed:', error))
    .finally(() => {
      if (pending.get(repoId) === tracked) {
        pending.delete(repoId)
      }
    })
  pending.set(repoId, tracked)
}

/** Resolves once `repoId`'s drive lookup has settled, or after 5 s whatever it is doing; at once if none. */
export async function newDriveProjectPinSettled(repoId: string): Promise<void> {
  const tracked = pending.get(repoId)
  if (!tracked) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const capped = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, NEW_DRIVE_PIN_WAIT_MS)
    timer.unref?.()
  })
  try {
    await Promise.race([tracked, capped])
  } finally {
    clearTimeout(timer)
  }
}
