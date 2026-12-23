import type { RunSession, SessionState } from '../../contracts'
import { stopSessionLeftovers } from '../leftover-processes'
import { removeSecretGuard } from '../secret-guard-settings'
import { unsavedWork } from './git-workspace'
import type { createOrcaCli, Exec } from './orca-cli'
import type { createSessionRecords, SessionRecord } from './session-records'

type CleanupDeps = {
  exec: Exec
  cli: ReturnType<typeof createOrcaCli>
  records: ReturnType<typeof createSessionRecords>
  probe: (record: SessionRecord) => Promise<SessionState>
  close: (record: SessionRecord) => Promise<void>
}

/** The reason the workspace was kept, or null when nothing needs attention. */
export async function cleanupSession(
  session: RunSession,
  { exec, cli, records, probe, close }: CleanupDeps
): Promise<string | null> {
  const record = await records.read(session.id)
  if (!record || record.cleaned) {
    return null
  }
  const state = await probe(record)
  if (state !== 'dead') {
    if (!record.result || state === 'cannot-tell') {
      return null
    }
    await close(record)
  }
  if (record.kind === 'folder') {
    await stopSessionLeftovers(record, { exec, records, probe })
    await records.write({ ...record, cleaned: true })
    const open = (await records.all()).some(
      (other) => !other.cleaned && other.workspacePath === record.workspacePath
    )
    if (!open) {
      await removeSecretGuard(record.workspacePath)
    }
    return null
  }
  // Every claim and step of a ticket records its own session in the one worktree.
  const sharing = (await records.all()).filter((other) => other.worktreeId === record.worktreeId)
  for (const other of sharing) {
    if (other.id !== record.id && !other.cleaned && (await probe(other)) !== 'dead') {
      return null
    }
  }
  await stopSessionLeftovers(record, { exec, records, probe })
  const unsaved = await unsavedWork(exec, record.workspacePath, record.branch)
  if (unsaved) {
    return unsaved
  }
  try {
    // No --force: Orca refuses when it cannot prove the workspace is idle and clean.
    await cli.removeWorktree(record.worktreeId)
  } catch (error) {
    return `Orca would not remove it: ${error instanceof Error ? error.message : String(error)}`
  }
  for (const other of sharing) {
    await records.write({ ...other, cleaned: true })
  }
  return null
}
