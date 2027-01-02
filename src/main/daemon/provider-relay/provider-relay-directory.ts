import { lstat, mkdir, readdir, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import { supportsPosixFileModes } from '../endpoint/publication/daemon-private-file-modes'
import { relayRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import type { spawnManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { createClaudeChildTreeReaper } from '../../claude/child-process/claude-agent-sdk-exit-proof'

const RELAY_SPOOL_NAME = /^r-(\d+)-[0-9a-f-]{36}\.ndjson(?:\.line|\.compact)?$/

export type ProviderRelayDirectory = {
  directory: string
  spawn: typeof spawnManagedProviderProcess
  reaper: typeof createClaudeChildTreeReaper
}

export function providerRelayOwnershipJournalDir(runtimeDir: string): string {
  return join(runtimeDir, 'chat-relay', 'provider-processes')
}

async function hasOwnershipJournalEntries(journalDir: string): Promise<boolean> {
  const names = await readdir(journalDir).catch(() => [])
  return names.some((name) => name.endsWith('.json'))
}

/** Reaps dead-daemon provider orphans after readiness without loading spawn code when empty. */
export async function recoverOrphanedProviderRelaysOnStartup(
  runtimeDir: string,
  bootId: string | null,
  log?: (event: string, details?: Record<string, unknown>) => void
): Promise<boolean> {
  if (process.platform === 'win32' || !bootId) {
    return false
  }
  const journalDir = providerRelayOwnershipJournalDir(runtimeDir)
  if (!(await hasOwnershipJournalEntries(journalDir))) {
    return false
  }
  try {
    const { sweepOrphanedProviderOwnership } =
      await import('../../provider-process/provider-ownership-journal')
    const swept = await sweepOrphanedProviderOwnership(journalDir, bootId)
    if (swept) {
      log?.('relay-orphans-recovered', { journalDir })
    }
    return swept
  } catch (error) {
    log?.('relay-orphan-recovery-failed', { error: errorMessage(error) })
    return false
  }
}

/** Sweeps primary and lazy-relay ownership journals for a profile after daemon death. */
export async function recoverOrphanedProviderRelaysForRuntimeDir(
  primaryRuntimeDir: string | null
): Promise<boolean> {
  if (process.platform === 'win32' || !primaryRuntimeDir) {
    return false
  }
  const candidates = [
    providerRelayOwnershipJournalDir(primaryRuntimeDir),
    providerRelayOwnershipJournalDir(relayRuntimeDirFor(primaryRuntimeDir))
  ]
  const present = await Promise.all(candidates.map(hasOwnershipJournalEntries))
  const nonEmpty = candidates.filter((_, index) => present[index])
  if (nonEmpty.length === 0) {
    return false
  }
  const [{ readSystemBootId }, { sweepOrphanedProviderOwnership }] = await Promise.all([
    import('../../system/system-boot'),
    import('../../provider-process/provider-ownership-journal')
  ])
  const bootId = await readSystemBootId()
  if (!bootId) {
    return false
  }
  let swept = false
  for (const journalDir of nonEmpty) {
    try {
      if (await sweepOrphanedProviderOwnership(journalDir, bootId)) {
        swept = true
      }
    } catch {
      // Keep sweeping sibling relay directories if one fails privacy or I/O verification.
    }
  }
  return swept
}

/** Spawn code loads on the first chat only, so a daemon that never relays starts as fast as before. */
export async function prepareProviderRelayDirectory(
  runtimeDir: string
): Promise<ProviderRelayDirectory> {
  const directory = join(runtimeDir, 'chat-relay')
  const journal = providerRelayOwnershipJournalDir(runtimeDir)
  await mkdir(journal, { recursive: true, mode: 0o700 })
  // Windows has no mode bits; the app makes this folder owner-only before it relays there.
  const modes = supportsPosixFileModes()
  for (const path of [directory, journal]) {
    const info = await lstat(path)
    if (!info.isDirectory()) {
      throw new Error('Relay directory is not a folder')
    }
    if ((modes && (info.mode & 0o077) !== 0) || (process.getuid && info.uid !== process.getuid())) {
      // The app words this for a person, so it names the folder from Orca's data folder on.
      const slot = basename(runtimeDir) === 'relay' ? 'daemon/relay' : 'daemon'
      const name = path === journal ? 'chat-relay/provider-processes' : 'chat-relay'
      throw new Error(`Relay directory is not private: ${slot}/${name}`)
    }
  }
  const [
    { spawnManagedProviderProcess },
    { installProviderOwnershipDirectory },
    { createClaudeChildTreeReaper }
  ] = await Promise.all([
    import('../../provider-process/managed-provider-process'),
    import('../../provider-process/provider-ownership-journal'),
    import('../../claude/child-process/claude-agent-sdk-exit-proof')
  ])
  installProviderOwnershipDirectory(journal)
  await removeDeadOwnersSpools(directory)
  return { directory, spawn: spawnManagedProviderProcess, reaper: createClaudeChildTreeReaper }
}

/** A spool only its creating daemon can read; once that daemon is proven gone, nobody can. */
async function removeDeadOwnersSpools(directory: string): Promise<void> {
  const names = await readdir(directory).catch(() => [])
  // One probe per owner: a surviving daemon may hold many spools.
  const gone = new Map<number, boolean>()
  for (const name of names) {
    const owner = Number(RELAY_SPOOL_NAME.exec(name)?.[1] ?? process.pid)
    if (owner === process.pid) {
      continue
    }
    if (!gone.has(owner)) {
      gone.set(owner, ownerProvenGone(owner))
    }
    if (gone.get(owner)) {
      await unlink(join(directory, name)).catch(() => {})
    }
  }
}

/** Only a proven-absent pid (ESRCH) frees a spool; "can't tell" keeps it. */
function ownerProvenGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}
