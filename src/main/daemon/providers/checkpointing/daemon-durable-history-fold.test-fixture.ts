import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import { encodeLogBatch, encodeLogHeader } from '../../history/storage/terminal-history-log'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from '../../sessions/daemon-session-scrollback-window'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import type { TerminalCheckpointFile } from '../../protocol/daemon-checkpoint-file'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import type { SessionMeta } from '../../history/storage/terminal-history-metadata'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

export const FOLD_COLS = 80
export const FOLD_ROWS = 24
/** The only batch in the written log. */
export const FOLD_LOG_SEQ = 2

export type DurableHistoryFoldSession = {
  /** Output the disk checkpoint already covers. */
  base: string
  /** Appended to output.log since that checkpoint. */
  log: PendingOutputRecord[]
  /** Still queued in the daemon when the fold runs. */
  pending: PendingOutputRecord[]
  resizeModel?: string
  shellId?: string
}

function applyRecords(emulator: HeadlessEmulator, records: readonly PendingOutputRecord[]): void {
  for (const record of records) {
    if (record.kind === 'output') {
      emulator.writeSync(record.data)
    } else if (record.kind === 'resize') {
      emulator.resize(record.cols, record.rows)
    } else {
      emulator.clearScrollback()
    }
  }
}

/** Writes the files a daemon leaves after a checkpoint plus one log batch; returns its live snapshot. */
export function writeDurableHistoryFoldSession(
  basePath: string,
  sessionId: string,
  session: DurableHistoryFoldSession
): TerminalSnapshot {
  const checkpointed = new HeadlessEmulator({
    cols: FOLD_COLS,
    rows: FOLD_ROWS,
    scrollback: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
  })
  const live = new HeadlessEmulator({
    cols: FOLD_COLS,
    rows: FOLD_ROWS,
    scrollback: DAEMON_SESSION_SCROLLBACK_ROWS
  })
  try {
    checkpointed.writeSync(session.base)
    live.writeSync(session.base)
    applyRecords(live, session.log)
    applyRecords(live, session.pending)

    const { frameRestoreAnsi: _frame, ...snapshot } = checkpointed.getSnapshot()
    const checkpoint: TerminalCheckpointFile = {
      ...snapshot,
      generation: 1,
      pendingOutputSeq: FOLD_LOG_SEQ - 1,
      ...(session.shellId ? { shellId: session.shellId } : {}),
      checkpointedAt: '2026-04-15T11:00:00Z'
    }
    const meta: SessionMeta = {
      cwd: '/home/user/project',
      cols: FOLD_COLS,
      rows: FOLD_ROWS,
      startedAt: '2026-04-15T10:00:00Z',
      endedAt: null,
      exitCode: null,
      ...(session.resizeModel ? { resizeModel: session.resizeModel } : {})
    }
    const dir = join(basePath, getHistorySessionDirName(sessionId))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta))
    writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify(checkpoint))
    writeFileSync(
      join(dir, 'output.log'),
      Buffer.concat([encodeLogHeader(1), encodeLogBatch(FOLD_LOG_SEQ, session.log)])
    )
    return live.getSnapshot()
  } finally {
    checkpointed.dispose()
    live.dispose()
  }
}

export function numberedLines(from: number, to: number, decorate = (text: string) => text): string {
  let output = ''
  for (let line = from; line <= to; line += 1) {
    output += `${decorate(`line ${String(line).padStart(4, '0')}`)}\r\n`
  }
  return output
}
