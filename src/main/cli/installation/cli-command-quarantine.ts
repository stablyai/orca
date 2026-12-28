import { link, readlink, rmdir, symlink, unlink } from 'node:fs/promises'
import {
  hasSameIdentity,
  hasSameSnapshot,
  readEntrySnapshot,
  type CommandQuarantine
} from './cli-command-filesystem-transaction'

/** Puts a set-aside command back, never over an entry that took its place meanwhile. */
export async function restoreQuarantinedCommand(
  quarantine: CommandQuarantine,
  commandPath: string
): Promise<void> {
  if (!quarantine.snapshot) {
    await rmdir(quarantine.directoryPath)
    return
  }
  await assertHeldIdentity(quarantine)
  try {
    await (quarantine.snapshot.isSymbolicLink
      ? symlink(await readlink(quarantine.heldPath), commandPath)
      : link(quarantine.heldPath, commandPath))
    const restored = await readEntrySnapshot(commandPath)
    const restoredSymlink =
      restored?.isSymbolicLink && quarantine.snapshot.isSymbolicLink
        ? (await readlink(commandPath)) === (await readlink(quarantine.heldPath))
        : false
    if (
      !restored ||
      (!restoredSymlink && !hasSameIdentity(restored.identity, quarantine.snapshot.identity))
    ) {
      throw new Error('The restored command identity could not be verified.')
    }
    await discardQuarantinedCommand(quarantine, quarantine.snapshot.isSymbolicLink)
  } catch (error) {
    throw new Error(
      `The displaced entry is preserved at ${quarantine.heldPath}; ${commandPath} could not be restored without overwriting another entry.`,
      { cause: error }
    )
  }
}

export async function discardQuarantinedCommand(
  quarantine: CommandQuarantine,
  requireStableMetadata = true
): Promise<void> {
  if (quarantine.snapshot) {
    await assertHeldIdentity(quarantine, requireStableMetadata)
    await unlink(quarantine.heldPath)
  }
  await rmdir(quarantine.directoryPath)
}

async function assertHeldIdentity(
  quarantine: CommandQuarantine,
  requireStableMetadata = true
): Promise<void> {
  const current = await readEntrySnapshot(quarantine.heldPath)
  if (
    !current ||
    !quarantine.snapshot ||
    !(requireStableMetadata
      ? hasSameSnapshot(current, quarantine.snapshot)
      : hasSameIdentity(current.identity, quarantine.snapshot.identity))
  ) {
    throw new Error(`The quarantined command changed at ${quarantine.heldPath}.`)
  }
}
