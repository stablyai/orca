import { existsSync, promises as fsPromises } from 'node:fs'
import { join } from 'node:path'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { ColdRestorePayload } from '../../history/restoration/cold-restore-payload-cache'
import type { HistoryReader } from '../../history/restoration/history-reader'
import type { HistoryManager } from '../../history/storage/history-manager'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import type { HistoryRecoveryFreeze } from '../../history/storage/terminal-history-recovery-quarantine'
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

export async function openOrAdoptNewSessionHistory(params: {
  historyPath: string | undefined
  historyManager: HistoryManager
  sessionId: string
  sourceSessionId: string | undefined
  historySeeded: boolean | undefined
  hasSeedSegments: boolean
  cwd: string
  cols: number
  rows: number
  recoveryFreeze: HistoryRecoveryFreeze | undefined
  quarantineUnreadableRecovery: boolean
  markNeedsFullCheckpoint: () => void
}): Promise<void> {
  const adopted =
    params.sourceSessionId &&
    params.historySeeded === true &&
    (await adoptSeededSourceHistory(
      params.historyPath,
      params.historyManager,
      params.sourceSessionId,
      params.sessionId
    ))
  if (adopted) {
    params.historyManager.abandonRecoveryFreeze(params.recoveryFreeze)
    params.markNeedsFullCheckpoint()
    return
  }
  await params.historyManager.openSession(params.sessionId, {
    cwd: params.cwd,
    cols: params.cols,
    rows: params.rows,
    ...(params.recoveryFreeze ? { recoveryFreeze: params.recoveryFreeze } : {}),
    ...(params.quarantineUnreadableRecovery ? { quarantineUnreadableRecovery: true } : {})
  })
  if (params.hasSeedSegments && params.historySeeded === true) {
    params.markNeedsFullCheckpoint()
  }
}
