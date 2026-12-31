import { randomUUID } from 'node:crypto'
import { realpath, rm } from 'node:fs/promises'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import { runClaudeConfigServerDropInWorker } from '../../claude-accounts/profiles/setup/claude-profile-setup-worker'
import type { ClaudeConfigServerDrop } from './claude-config-server-drop'
import { lockClaudeConfig, runSerializedForClaudeConfig } from './claude-global-config-lock'

const CLAUDE_STALE_LOCK_MS = 10_000
const DROP_TIMEOUT_MS = 10_000

/**
 * Takes servers out of Claude's config where Claude's own commands could: an old lock is dead, and
 * neither a lock it can't take nor a read-only file or folder stops it. Throws when that failed or
 * took too long; the caller never waits longer than the limit.
 */
export async function dropClaudeServersAsClaude(
  configFile: string,
  servers: ClaudeConfigServerDrop['servers']
): Promise<void> {
  const deadline = Date.now() + DROP_TIMEOUT_MS
  const stagedSuffix = `.orca-${randomUUID()}.tmp`
  const dropped = runSerializedForClaudeConfig(configFile, async () => {
    const release = await lockClaudeConfig(configFile, CLAUDE_STALE_LOCK_MS).catch(() => null)
    try {
      // Settles once the worker has exited, so no other edit of Orca's meets a late write.
      await runClaudeConfigServerDropInWorker({ configFile, servers, stagedSuffix, deadline })
    } catch (error) {
      const target = await realpath(configFile).catch(() => configFile)
      await rm(`${target}${stagedSuffix}`, { force: true }).catch(() => {})
      throw error
    } finally {
      await release?.().catch(() => {})
    }
  })
  const settled = dropped.then(
    () => null,
    (error: unknown) => ({ error })
  )
  const outcome = await awaitWithinDeadline(settled, deadline, Date.now)
  if (!outcome.ok) {
    throw new Error("Editing Claude Code's config took too long.")
  }
  if (outcome.value) {
    throw outcome.value.error
  }
}
