// View records are kept as long as their chat is; a folder whose chat the host no longer holds is removed.

import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  isMcpAppViewSessionFolderName,
  mcpAppViewSessionFolderName,
  mcpAppViewStoreRootFor
} from './mcp-app-view-store'

export type McpAppViewSweepDeps = {
  stateDirectory: string
  /** Include unreadable chats; null means the roster cannot be trusted. */
  listHeldSessionIds: () => readonly string[] | null
  logger: StructuredAgentSessionLogger
}

const MAX_REMOVALS_PER_RUN = 200
// Delay the first sweep to avoid competing with session restore.
const FIRST_SWEEP_DELAY_MS = 3 * 60_000
const SWEEP_INTERVAL_MS = 6 * 60 * 60_000

export async function sweepMcpAppViewFolders(deps: McpAppViewSweepDeps): Promise<number> {
  const root = mcpAppViewStoreRootFor(deps.stateDirectory)
  // List folders first: each was created after its chat record, so the later roster must include it.
  const entries = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  })
  const held = deps.listHeldSessionIds()
  if (!held || entries.length === 0) {
    return 0
  }
  const heldFolders = new Set(held.map(mcpAppViewSessionFolderName))
  let removed = 0
  for (const entry of entries) {
    if (removed >= MAX_REMOVALS_PER_RUN) {
      break
    }
    // Dirents inspect the entry itself; never follow or remove symlinks.
    if (
      !entry.isDirectory() ||
      !isMcpAppViewSessionFolderName(entry.name) ||
      heldFolders.has(entry.name)
    ) {
      continue
    }
    try {
      await rm(join(root, entry.name), { recursive: true, force: true })
      removed += 1
    } catch (error) {
      deps.logger.warn('MCP App view records could not be removed', {
        scope: 'mcpAppViews.sweep',
        error
      })
    }
  }
  return removed
}

/** Schedules the sweep; the returned stop also runs `stopOther`, the sweep it is installed beside. */
export function scheduleMcpAppViewSweepWith(
  stopOther: (() => void) | undefined,
  deps: McpAppViewSweepDeps
): () => void {
  const stop = scheduleMcpAppViewSweep(deps)
  return () => {
    stopOther?.()
    stop()
  }
}

function scheduleMcpAppViewSweep(deps: McpAppViewSweepDeps): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const run = async (): Promise<void> => {
    try {
      await sweepMcpAppViewFolders(deps)
    } catch (error) {
      deps.logger.warn('MCP App view sweep failed', { scope: 'mcpAppViews.sweep', error })
    }
    arm(SWEEP_INTERVAL_MS)
  }
  const arm = (delayMs: number): void => {
    if (stopped) {
      return
    }
    timer = setTimeout(() => void run(), delayMs)
    timer.unref?.()
  }
  arm(FIRST_SWEEP_DELAY_MS)
  return () => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
    }
  }
}
