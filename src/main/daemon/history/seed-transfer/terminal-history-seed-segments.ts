import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { normalizePtySize } from '../../protocol/daemon-pty-size'
import {
  PROCESS_BOUNDARY_GROUND,
  RESET_GRAPHIC_RENDITION
} from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { buildDefaultTabStopSequence } from '#shared/terminal/replay/terminal-tab-stop-restore'
import { buildFreshShellViewportSequence } from '#shared/terminal/viewport/terminal-fresh-shell-viewport'

export type HistorySeedSource = {
  modes: { alternateScreen: boolean }
  scrollbackAnsi?: string
  snapshotAnsi: string
  rehydrateSequences: string
  /** Width of the session being seeded, not of the capture. */
  cols: number
  rows: number
}

// Reset modes after seeding the daemon too, or downstream snapshots (including mobile) re-arm dead TUI state.

export function getRecoveredHistorySeedSegments(
  restoreInfo: HistorySeedSource,
  shellPosition = freshShellViewport(restoreInfo)
): readonly string[] {
  const processBoundary = `${PROCESS_BOUNDARY_GROUND}${buildDefaultTabStopSequence(restoreInfo.cols)}`
  if (restoreInfo.modes.alternateScreen) {
    const normalBuffer = restoreInfo.scrollbackAnsi || restoreInfo.snapshotAnsi
    return normalBuffer
      ? [`${RESET_GRAPHIC_RENDITION}${normalBuffer}`, processBoundary, shellPosition]
      : []
  }
  const recovered = [restoreInfo.rehydrateSequences, restoreInfo.snapshotAnsi].filter(
    (segment) => segment.length > 0
  )
  // Preserve the empty sentinel used to gate respawn and history re-anchoring.
  if (recovered.length === 0) {
    return []
  }
  // A new process must not complete an escape sequence left by its predecessor.
  const [firstRecovered, ...remainingRecovered] = recovered
  return [
    `${RESET_GRAPHIC_RENDITION}${firstRecovered}`,
    ...remainingRecovered,
    processBoundary,
    shellPosition
  ]
}

// Why: match the window's fresh-shell start, or a reattach shows the new prompt beside the old one (`$ $`).
// This runs on the PTY's own host, so its platform names the PTY backend.
function freshShellViewport(restoreInfo: Pick<HistorySeedSource, 'rows'>): string {
  return buildFreshShellViewportSequence(restoreInfo.rows, process.platform === 'win32')
}

export function resolveHistorySeedSegments(
  restoreInfo: HistorySeedSource | null,
  opts: Pick<PtySpawnOptions, 'attachOnly' | 'historySeed' | 'isNewSession' | 'cols' | 'rows'>,
  mintedSession: boolean
): readonly string[] | null {
  if (restoreInfo) {
    return getRecoveredHistorySeedSegments(restoreInfo)
  }
  const seed = opts.historySeed
  if (opts.attachOnly === true || !(opts.isNewSession === true || mintedSession) || !seed) {
    return null
  }
  return getRecoveredHistorySeedSegments(
    {
      modes: { alternateScreen: Boolean(seed.alternateScreen) },
      scrollbackAnsi: seed.scrollbackAnsi ?? '',
      // In alternate screen, seed.data carries rehydrateSequences (\x1b[?1049h); seed only the normal buffer.
      snapshotAnsi: seed.alternateScreen ? '' : seed.data,
      rehydrateSequences: '',
      cols: normalizePtySize(opts.cols, opts.rows).cols,
      rows: seed.rows
    },
    buildFreshShellViewportSequence(opts.rows, process.platform === 'win32')
  )
}

/** A slept pane's saved screen already ends at a process boundary. */
export function sleptScreenSeedSegments(
  scrollback: string,
  rows: number,
  shellPosition = freshShellViewport({ rows })
): readonly string[] {
  return [`${RESET_GRAPHIC_RENDITION}${scrollback}`, shellPosition]
}

export function isMemoryHistorySeeded(
  restoreInfo: unknown,
  context: {
    historyRecovery: { identityChanged: boolean }
    historySeedSegments: readonly string[] | null
  },
  result: { isNew: boolean; historySeeded?: boolean }
): boolean {
  return (
    !restoreInfo &&
    !context.historyRecovery.identityChanged &&
    result.isNew &&
    Boolean(context.historySeedSegments?.length) &&
    result.historySeeded === true
  )
}

export function markMemorySeededForCheckpoint(
  sessionId: string,
  sessionsNeedingFullCheckpoint: Set<string>,
  lastFullCheckpointAt: Map<string, number>,
  markSessionDirty: (id: string) => void
): void {
  sessionsNeedingFullCheckpoint.add(sessionId)
  lastFullCheckpointAt.delete(sessionId)
  markSessionDirty(sessionId)
}
