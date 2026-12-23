import type { RunSession, SessionState } from '../../contracts'
import { stopSessionLeftovers } from '../leftover-processes'
import { removeSecretGuard } from '../secret-guard-settings'
import { unsavedWork } from '../orca/git-workspace'
import type { createSessionRecords, SessionRecord } from '../orca/session-records'
import type { HerdrExec } from './herdr-cli'

type CleanupDeps = {
  exec: HerdrExec
  records: ReturnType<typeof createSessionRecords>
  probe: (record: SessionRecord) => Promise<SessionState>
  close: (record: SessionRecord) => Promise<void>
}

/** The reason the workspace was kept, or null when nothing needs attention. */
export async function cleanupSession(
  session: RunSession,
  { exec, records, probe, close }: CleanupDeps
): Promise<string | null> {
  const record = await records.read(session.id)
  if (!record || record.cleaned) {
    return null
  }
  // Each step has its own pane in the one checkout; none may still be at work.
  const sharing = (await records.all()).filter(
    (other) => !other.cleaned && other.workspacePath === record.workspacePath
  )
  const finished: SessionRecord[] = []
  for (const other of record.kind === 'folder' ? [record] : sharing) {
    const state = await probe(other)
    if (state !== 'dead' && (!other.result || state === 'cannot-tell')) {
      return null
    }
    finished.push(other)
  }
  for (const other of finished) {
    await close(other)
  }
  await stopSessionLeftovers(record, { exec, records, probe })
  if (record.kind === 'folder') {
    await records.write({ ...record, cleaned: true })
    const open = (await records.all()).some(
      (other) => !other.cleaned && other.workspacePath === record.workspacePath
    )
    if (!open) {
      await removeSecretGuard(record.workspacePath)
    }
    return null
  }
  const unsaved = await unsavedWork(exec, record.workspacePath, record.branch)
  if (unsaved) {
    return unsaved
  }
  // No --force: git refuses a locked or dirty worktree. Run from inside it, so no repo path is kept.
  const removed = await exec(
    'git',
    ['worktree', 'remove', record.workspacePath],
    record.workspacePath
  )
  if (removed.code !== 0) {
    return `git would not remove it: ${removed.stderr.trim().slice(0, 200)}`
  }
  for (const other of sharing) {
    await records.write({ ...other, closed: true, cleaned: true })
  }
  return null
}
