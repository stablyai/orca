import { copyFile, cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'

type PendingMove = { source: string; target: string }

/** Whether both names reach one entry, as they do once the account shares its history again. */
async function isSameEntry(source: string, target: string): Promise<boolean> {
  const [from, to] = await Promise.all([
    stat(source, { bigint: true }).catch(() => null),
    stat(target, { bigint: true }).catch(() => null)
  ])
  return from !== null && to !== null && from.dev === to.dev && from.ino === to.ino
}

/** Removes a source whose move already published, never the published copy itself. */
async function removePublishedSource({ source, target }: PendingMove): Promise<void> {
  if (!(await isSameEntry(source, target))) {
    await rm(source, { recursive: true, force: true })
  }
}

/** Rename keeps it atomic on one volume; another volume copies under a staging name first, so
 *  the target never appears half-written. A target that exists is therefore complete: only the
 *  source's removal failed, and a retry finishes that instead of copying a partial source. */
async function moveEntry(source: string, target: string): Promise<void> {
  if (await stat(target).catch(() => null)) {
    await removePublishedSource({ source, target })
    return
  }
  try {
    await rename(source, target)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) {
      throw error
    }
    const isDirectory = (await stat(source)).isDirectory()
    const staging = `${target}.orca-partial`
    await rm(staging, { recursive: true, force: true })
    await (isDirectory ? cp(source, staging, { recursive: true }) : copyFile(source, staging))
    await rename(staging, target)
    await rm(source, { recursive: true, force: true })
  }
}

/** Moves still owing their source's removal, kept beside the account's home (outside the history
 *  Claude and the vault scan) so a launch that already finds the transcript finishes them. */
function pendingCleanupPath(claudeConfigDir: string, sessionId: string): string | null {
  return /^[A-Za-z0-9_-]+$/.test(sessionId)
    ? join(dirname(claudeConfigDir), 'pending-adoption-cleanup', `${sessionId}.json`)
    : null
}

/** Removes sources whose move already published; the published copy stays authoritative, so a
 *  partially removed source is never copied over it. Failures keep the record for the next launch. */
export async function finishPendingClaudeTranscriptAdoption(input: {
  providerSessionId: string
  claudeConfigDir: string
}): Promise<void> {
  const pendingPath = pendingCleanupPath(input.claudeConfigDir, input.providerSessionId)
  const text = pendingPath ? await readFile(pendingPath, 'utf8').catch(() => null) : null
  if (!pendingPath || text === null) {
    return
  }
  try {
    const parsed: unknown = JSON.parse(text)
    const moves = (Array.isArray(parsed) ? parsed : []).filter(
      (move): move is PendingMove =>
        typeof move?.source === 'string' && typeof move?.target === 'string'
    )
    for (const move of moves) {
      if (await stat(move.target).catch(() => null)) {
        await removePublishedSource(move)
      }
    }
    const settled = await Promise.all(
      moves.map(
        async ({ source, target }) =>
          (await stat(source).catch(() => null)) === null || (await isSameEntry(source, target))
      )
    )
    if (settled.every(Boolean)) {
      await rm(pendingPath, { force: true })
    }
  } catch (error) {
    console.warn('[claude-profile] Could not finish moving a chat into separate history:', error)
  }
}

/**
 * A chat created on an account whose history was later separated still has its transcript in
 * System default's shared history. Moves it (and its subagent folder) into the account's own
 * history so the chat resumes there. Only a chat founded on that same account moves: one from
 * another account is never taken.
 */
export async function adoptClaudeTranscriptIntoIsolatedAccount(input: {
  router: Pick<ClaudeProfileRouter, 'savedAccount' | 'accountHome' | 'systemDefaultHome'>
  providerSessionId: string
  claudeConfigDir: string
  recordHome: string
  cwd?: string
}): Promise<boolean> {
  const { router, claudeConfigDir } = input
  // An account folder is <dataRoot>/claude-profiles/<accountId>/home.
  const accountId = basename(dirname(claudeConfigDir))
  if (
    input.recordHome !== claudeConfigDir ||
    !router.savedAccount(accountId)?.historyIsolated ||
    router.accountHome(accountId) !== claudeConfigDir
  ) {
    return false
  }
  const source = await resolveSessionFilePath('claude', input.providerSessionId, {
    claudeProjectsDir: join(router.systemDefaultHome(), 'projects'),
    cwd: input.cwd
  })
  if (!source) {
    return false
  }
  const bucket = join(claudeConfigDir, 'projects', basename(dirname(source)))
  await mkdir(bucket, { recursive: true, mode: 0o700 })
  // Why: the transcript moves last because the launch takes it as proof the move finished; a
  // failure before then leaves it shared and the next launch retries the whole move.
  const subagents = source.replace(/\.jsonl$/, '')
  const moves: PendingMove[] = [
    ...((await stat(subagents).catch(() => null))?.isDirectory()
      ? [{ source: subagents, target: join(bucket, basename(subagents)) }]
      : []),
    { source, target: join(bucket, basename(source)) }
  ]
  const pendingPath = pendingCleanupPath(claudeConfigDir, input.providerSessionId)
  if (pendingPath) {
    await mkdir(dirname(pendingPath), { recursive: true, mode: 0o700 })
    await writeFile(pendingPath, JSON.stringify(moves), { mode: 0o600 })
  }
  for (const move of moves) {
    await moveEntry(move.source, move.target)
  }
  if (pendingPath) {
    await rm(pendingPath, { force: true })
  }
  return true
}
