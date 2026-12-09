import { existsSync, promises as fsPromises } from 'node:fs'
import { join } from 'node:path'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { ColdRestorePayload } from '../../history/restoration/cold-restore-payload-cache'
import type { HistoryReader } from '../../history/restoration/history-reader'
import type { HistoryManager } from '../../history/storage/history-manager'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import type { DaemonPtySpawnContext } from './daemon-pty-spawn-request'
import type { DaemonCreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import { takeHistoryRecoveryFreeze } from '../checkpointing/daemon-history-recovery-freeze'
import { hasTerminalHistoryRecoveryProtection } from '../../history/storage/terminal-history-recovery-quarantine'
import { getRecoveredHistorySeedSegments } from '../../history/seed-transfer/terminal-history-seed-segments'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { RESET_GRAPHIC_RENDITION } from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { buildFreshShellViewportSequence } from '../../../../shared/terminal/viewport/terminal-fresh-shell-viewport'

export function resolveHistorySeedSourceSessionId(
  opts: PtySpawnOptions,
  sessionId: string
): string | undefined {
  return !opts.attachOnly &&
    opts.historySeedFromSessionId &&
    opts.historySeedFromSessionId !== sessionId &&
    (opts.isNewSession === true || opts.sessionId === undefined)
    ? opts.historySeedFromSessionId
    : undefined
}

export async function readHistorySeedSegmentsFromSource(
  historyReader: HistoryReader | null,
  sourceSessionId: string | undefined,
  wslDistro: string | undefined,
  effectiveRows: number,
  cachedPayload?: ColdRestorePayload
): Promise<readonly string[] | null> {
  if (!sourceSessionId) {
    return null
  }
  const shellPosition = buildFreshShellViewportSequence(effectiveRows, process.platform === 'win32')
  // Reuse the authoritative payload cached by keepHistory shutdown to avoid a second disk read/parse.
  if (cachedPayload?.scrollback) {
    return [`${RESET_GRAPHIC_RENDITION}${cachedPayload.scrollback}`, shellPosition]
  }
  if (!historyReader) {
    return null
  }
  const detection = await historyReader.detectColdRestoreState(sourceSessionId, { wslDistro })
  if (detection.status !== 'restored') {
    return null
  }
  return getRecoveredHistorySeedSegments(detection.restoreInfo, shellPosition)
}

export function formatHistorySeedAnsi(
  segments: readonly string[] | null,
  shellPosition: string | undefined
): string | undefined {
  if (!segments || segments.length === 0) {
    return undefined
  }
  return shellPosition && segments.length >= 2
    ? [...segments.slice(0, -1), shellPosition].join('')
    : segments.join('')
}

export async function adoptSeededSourceHistory(
  historyPath: string | undefined,
  historyManager: HistoryManager,
  sourceSessionId: string,
  targetSessionId: string,
  renameDir: (src: string, dest: string) => Promise<unknown> = renameFileWithWindowsRetryAsync
): Promise<boolean> {
  if (!historyPath || sourceSessionId === targetSessionId) {
    return false
  }
  historyManager.suspendSession(sourceSessionId)
  const sourceDir = join(historyPath, getHistorySessionDirName(sourceSessionId))
  const targetDir = join(historyPath, getHistorySessionDirName(targetSessionId))
  if (
    !existsSync(sourceDir) ||
    existsSync(targetDir) ||
    hasTerminalHistoryRecoveryProtection(historyPath, targetSessionId)
  ) {
    return false
  }
  try {
    await renameDir(sourceDir, targetDir)
  } catch {
    try {
      await fsPromises.cp(sourceDir, targetDir, {
        recursive: true,
        force: false,
        errorOnExist: true
      })
    } catch {
      await fsPromises.rm(targetDir, { recursive: true, force: true }).catch(() => {})
      return false
    }
  }
  historyManager.reopenSession(targetSessionId)
  return true
}

export async function openOrAdoptNewSessionHistory(
  historyPath: string | undefined,
  historyManager: HistoryManager,
  context: DaemonPtySpawnContext,
  result: DaemonCreateOrAttachResult,
  markNeedsFullCheckpoint: () => void
): Promise<void> {
  const { sessionId, opts, historyRecovery, effectiveCwd, effectiveCols, effectiveRows } = context
  const recoveryFreeze = takeHistoryRecoveryFreeze(historyRecovery, sessionId)
  const adopted =
    opts.historySeedFromSessionId &&
    result.historySeeded === true &&
    (await adoptSeededSourceHistory(
      historyPath,
      historyManager,
      opts.historySeedFromSessionId,
      sessionId
    ))
  if (adopted) {
    historyManager.abandonRecoveryFreeze(recoveryFreeze)
    markNeedsFullCheckpoint()
    return
  }
  await historyManager.openSession(sessionId, {
    cwd: effectiveCwd ?? '',
    cols: effectiveCols,
    rows: effectiveRows,
    ...(recoveryFreeze ? { recoveryFreeze } : {}),
    ...(historyRecovery.unreadableSessionId === sessionId
      ? { quarantineUnreadableRecovery: true }
      : {})
  })
  if (context.historySeedSegments?.length && result.historySeeded === true) {
    markNeedsFullCheckpoint()
  }
}
