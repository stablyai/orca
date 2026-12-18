import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { readNodeFileHandleWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import type { SessionMeta } from '../storage/terminal-history-metadata'
import type { ColdRestoreInfo } from './terminal-history-cold-restore-info'
import { getHistorySessionDirName } from '../storage/history-paths'
import { readTerminalHistoryTextAsync } from '../storage/terminal-history-file-reader'
import { TERMINAL_HISTORY_LEGACY_SCROLLBACK_MAX_BYTES } from '../storage/terminal-history-file-limits'

const ALT_SCREEN_ON = '\x1b[?1049h'
const ALT_SCREEN_OFF = '\x1b[?1049l'
const ALT_SCREEN_ON_BYTES = Buffer.from(ALT_SCREEN_ON, 'utf8')

// Sessions predating checkpoints may have only scrollback.bin.
export async function detectColdRestoreFromLegacyScrollback(
  basePath: string,
  sessionId: string,
  meta: SessionMeta
): Promise<ColdRestoreInfo | null> {
  const scrollbackPath = join(basePath, getHistorySessionDirName(sessionId), 'scrollback.bin')
  if (!existsSync(scrollbackPath)) {
    return null
  }
  try {
    const scrollback = await readTerminalHistoryTextAsync(
      scrollbackPath,
      TERMINAL_HISTORY_LEGACY_SCROLLBACK_MAX_BYTES
    )
    const truncated = truncateAltScreen(scrollback)
    return {
      snapshotAnsi: truncated,
      scrollbackAnsi: truncated,
      rehydrateSequences: '',
      cwd: meta.cwd,
      cols: meta.cols,
      rows: meta.rows,
      modes: {
        bracketedPaste: false,
        mouseTracking: false,
        applicationCursor: false,
        alternateScreen: false
      }
    }
  } catch {
    return null
  }
}

export function isAltScreenOnlyLegacyScrollback(data: string): boolean {
  if (!data.startsWith(ALT_SCREEN_ON)) {
    return false
  }
  let depth = 1
  let onIdx = data.indexOf(ALT_SCREEN_ON, ALT_SCREEN_ON.length)
  let offIdx = data.indexOf(ALT_SCREEN_OFF, ALT_SCREEN_ON.length)
  while (onIdx !== -1 || offIdx !== -1) {
    if (onIdx !== -1 && (offIdx === -1 || onIdx < offIdx)) {
      depth++
      onIdx = data.indexOf(ALT_SCREEN_ON, onIdx + ALT_SCREEN_ON.length)
    } else {
      depth--
      if (depth === 0) {
        return false
      }
      offIdx = data.indexOf(ALT_SCREEN_OFF, offIdx + ALT_SCREEN_OFF.length)
    }
  }
  return true
}

/** True when `filePath` starts with `\x1b[?1049h` and holds only an unfinished alternate-screen frame. */
export async function isAltScreenOnlyLegacyScrollbackFile(filePath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, 'r')
    // Gate multi-MB reads on the exact 8-byte prefix required for truncateAltScreen to empty the buffer.
    const prefix = Buffer.allocUnsafe(ALT_SCREEN_ON_BYTES.length)
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0)
    if (bytesRead < prefix.length || !prefix.equals(ALT_SCREEN_ON_BYTES)) {
      return false
    }
    const { buffer } = await readNodeFileHandleWithinLimit(
      handle,
      TERMINAL_HISTORY_LEGACY_SCROLLBACK_MAX_BYTES
    )
    return isAltScreenOnlyLegacyScrollback(buffer.toString('utf8'))
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** True for a legacy-only session dir whose scrollback.bin holds only an unfinished alternate-screen frame. */
export async function legacyScrollbackIsAltScreenOnly(
  basePath: string,
  sessionId: string
): Promise<boolean> {
  const dir = join(basePath, getHistorySessionDirName(sessionId))
  try {
    const entries = await readdir(dir)
    if (
      !entries.includes('scrollback.bin') ||
      entries.some((entry) => entry !== 'meta.json' && entry !== 'scrollback.bin')
    ) {
      return false
    }
    return await isAltScreenOnlyLegacyScrollbackFile(join(dir, 'scrollback.bin'))
  } catch {
    return false
  }
}

// Exclude an unfinished alternate-screen session to avoid replaying a partial TUI.
function truncateAltScreen(data: string): string {
  let depth = 0
  let outermostUnmatchedOnIdx = -1

  let onIdx = data.indexOf(ALT_SCREEN_ON)
  let offIdx = data.indexOf(ALT_SCREEN_OFF)
  while (onIdx !== -1 || offIdx !== -1) {
    if (onIdx !== -1 && (offIdx === -1 || onIdx < offIdx)) {
      if (depth === 0) {
        outermostUnmatchedOnIdx = onIdx
      }
      depth++
      onIdx = data.indexOf(ALT_SCREEN_ON, onIdx + ALT_SCREEN_ON.length)
    } else {
      if (depth > 0) {
        depth--
      }
      offIdx = data.indexOf(ALT_SCREEN_OFF, offIdx + ALT_SCREEN_OFF.length)
    }
  }

  if (depth > 0 && outermostUnmatchedOnIdx !== -1) {
    return data.slice(0, outermostUnmatchedOnIdx)
  }

  return data
}
