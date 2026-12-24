import type { DaemonCreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { TerminalColdRestore } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { PROCESS_BOUNDARY_GROUND } from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { buildDefaultTabStopSequence } from '../../../../shared/terminal/replay/terminal-tab-stop-restore'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { ColdRestoreReplayWriter } from './cold-restore-replay-writer'
import { historyRestoreScrollbackRows } from './history-restore-scrollback-rows'
import type { ColdRestoreInfo } from './terminal-history-cold-restore-info'

export type ColdRestorePayload = TerminalColdRestore & { cols: number; rows: number }

export function coldRestorePayloadFromInfo(
  restoreInfo: ColdRestoreInfo
): ColdRestorePayload | null {
  // Rehydrate enters alt-screen; the appended ground exits it and would discard the recovered frame.
  const scrollback = restoreInfo.modes.alternateScreen
    ? restoreInfo.scrollbackAnsi || restoreInfo.snapshotAnsi || null
    : restoreInfo.rehydrateSequences + restoreInfo.snapshotAnsi
  if (!scrollback) {
    return null
  }
  return {
    // Main seeds its mirror from this payload, so it needs grounding too.
    scrollback: `${scrollback}${PROCESS_BOUNDARY_GROUND}${buildDefaultTabStopSequence(restoreInfo.cols)}`,
    cwd: restoreInfo.cwd,
    cols: restoreInfo.cols,
    rows: restoreInfo.rows,
    oscLinks: restoreInfo.oscLinks
  }
}

/** A paired client gets this in one RPC reply, which must not outgrow what the default depth sends. */
export async function coldRestoreAtDefaultDepth(
  payload: TerminalColdRestore
): Promise<TerminalColdRestore> {
  const cols = payload.cols ?? 80
  const rows = payload.rows ?? 24
  // History saved before the setting was lowered stays deep until its next save.
  if (
    historyRestoreScrollbackRows() <= DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT &&
    !hasMoreLinesThan(payload.scrollback, DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT + 2 * rows)
  ) {
    return payload
  }
  const { HeadlessEmulator } = await loadHeadlessEmulator()
  const emulator = new HeadlessEmulator({
    cols,
    rows,
    scrollback: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
  })
  try {
    if (!(await new ColdRestoreReplayWriter(emulator).write(payload.scrollback))) {
      return payload
    }
    const { rehydrateSequences, snapshotAnsi, oscLinks } = emulator.getSnapshot()
    return {
      ...payload,
      scrollback: `${rehydrateSequences}${snapshotAnsi}${PROCESS_BOUNDARY_GROUND}${buildDefaultTabStopSequence(cols)}`,
      oscLinks
    }
  } finally {
    emulator.dispose()
  }
}

function hasMoreLinesThan(text: string, limit: number): boolean {
  let at = -1
  for (let lines = 0; lines <= limit; lines += 1) {
    at = text.indexOf('\n', at + 1)
    if (at === -1) {
      return false
    }
  }
  return true
}

// Keep remount-safe payloads sticky while bounding their aggregate main-process footprint.
export const MAX_COLD_RESTORE_CACHE_BYTES = 16 * 1024 * 1024

export function getColdRestorePayloadBytes(payload: ColdRestorePayload): number {
  const oscLinkBytes =
    payload.oscLinks?.reduce((bytes, link) => bytes + link.uri.length * 2 + 24, 0) ?? 0
  // UTF-16 code-unit estimates avoid flattening or rescanning multi-MB string ropes.
  return (
    payload.scrollback.length * 2 +
    payload.cwd.length * 2 +
    (payload.shellPositionAnsi?.length ?? 0) * 2 +
    oscLinkBytes +
    16
  )
}

export class ColdRestorePayloadCache {
  private entries = new Map<string, { payload: ColdRestorePayload; bytes: number }>()
  private totalBytes = 0

  constructor(
    private readonly maxBytes = MAX_COLD_RESTORE_CACHE_BYTES,
    private readonly onEvict?: (sessionId: string) => void
  ) {}

  get byteSize(): number {
    return this.totalBytes
  }

  get(sessionId: string): ColdRestorePayload | undefined {
    const entry = this.entries.get(sessionId)
    if (!entry) {
      return undefined
    }
    this.entries.delete(sessionId)
    this.entries.set(sessionId, entry)
    return entry.payload
  }

  resolveSpawn(
    sessionId: string,
    result: Pick<
      DaemonCreateOrAttachResult,
      'historySeedShellPosition' | 'historySeeded' | 'isNew'
    >,
    awaitingReplacement: boolean
  ): { kind: 'cold'; payload: ColdRestorePayload } | { kind: 'live' } | null {
    const cached = this.get(sessionId)
    if (!cached) {
      return null
    }
    if (!result.isNew) {
      // A failed sleep can leave a checkpoint for a shell that never stopped.
      if (awaitingReplacement) {
        this.delete(sessionId)
        // If the live shell never got the recovered screen, read the disk fallback.
        return result.historySeeded === false ? null : { kind: 'live' }
      }
      return { kind: 'cold', payload: cached }
    }
    const payload = coldRestoreWithShellPosition(cached, result.historySeedShellPosition)
    this.set(sessionId, payload)
    return { kind: 'cold', payload }
  }

  has(sessionId: string): boolean {
    return this.entries.has(sessionId)
  }

  set(sessionId: string, payload: ColdRestorePayload): void {
    this.delete(sessionId)
    const bytes = getColdRestorePayloadBytes(payload)
    this.entries.set(sessionId, { payload, bytes })
    this.totalBytes += bytes

    while (this.totalBytes > this.maxBytes) {
      const oldestSessionId = this.entries.keys().next().value
      if (oldestSessionId === undefined) {
        break
      }
      this.delete(oldestSessionId)
      this.onEvict?.(oldestSessionId)
    }
  }

  delete(sessionId: string): boolean {
    const entry = this.entries.get(sessionId)
    if (!entry) {
      return false
    }
    this.entries.delete(sessionId)
    this.totalBytes -= entry.bytes
    return true
  }

  clear(): void {
    this.entries.clear()
    this.totalBytes = 0
  }
}

export function coldRestoreWithShellPosition(
  payload: ColdRestorePayload,
  shellPositionAnsi: string | undefined
): ColdRestorePayload {
  const { shellPositionAnsi: _prior, ...history } = payload
  return shellPositionAnsi ? { ...history, shellPositionAnsi } : history
}
