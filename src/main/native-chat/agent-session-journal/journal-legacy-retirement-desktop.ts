import type { TopodInstanceLock } from '../../topod/instance-lock/topod-instance-lock-hold'

// Only Electron preflight can nominate its acquired lock. Other hosts still run the proof.
let desktop: TopodInstanceLock | undefined

export async function setJournalRetirementDesktop(
  lock: TopodInstanceLock,
  packaged: boolean,
  serveMode: boolean
): Promise<void> {
  desktop = undefined
  if (!packaged || serveMode || lock.record.role !== 'desktop') {
    return
  }
  if (process.platform === 'linux') {
    const { isWslGuestProcessAsync } =
      await import('../../wsl/filesystem/wsl-guest-windows-drive-path')
    if (await isWslGuestProcessAsync()) {
      return
    }
  }
  desktop = lock
}

export function journalRetirementDesktop(): TopodInstanceLock | undefined {
  return desktop
}
