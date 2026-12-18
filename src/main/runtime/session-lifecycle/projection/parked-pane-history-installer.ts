import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rm, rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { coldRestorePayloadFromInfo } from '../../../daemon/history/restoration/cold-restore-payload-cache'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { isValidTerminalHistorySize } from '../../../daemon/history/restoration/terminal-history-dimensions'
import {
  isAltScreenOnlyLegacyScrollback,
  isAltScreenOnlyLegacyScrollbackFile,
  legacyScrollbackIsAltScreenOnly
} from '../../../daemon/history/restoration/terminal-history-legacy-scrollback-restore'
import {
  newTerminalHistoryMeta,
  readTerminalHistoryMetaAsync
} from '../../../daemon/history/storage/terminal-history-metadata'
import { isTerminalHistorySessionDirRecoveryProtectedAsync } from '../../../daemon/history/storage/terminal-history-recovery-quarantine'
import { removeTerminalHistorySessionDir } from '../../../daemon/history/storage/terminal-history-session-tombstone'
import { syncDirectory, writeFileDurable } from '../../../filesystem/durable-file-write'
import {
  paneHistorySessionDir,
  paneHistorySessionId
} from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'

const installingByDir = new Map<string, Promise<string | null>>()

const isEnoent = (err: unknown): boolean =>
  err instanceof Error && 'code' in err && err.code === 'ENOENT'

type LeafInstallPlan = {
  historyRoot: string
  sessionId: string
  dir: string
  inline: string | null
  ref: string | null
  cwd: string
  cols: number
  rows: number
  readRefPaths: (ref: string) => string[]
}

/** Installs every unbound parked leaf of `tabId` as an interrupted daemon history session. */
export async function installParkedTabHistory(input: {
  historyRoot: string
  worktreeId: string
  tabId: string
  session: WorkspaceSessionState | null | undefined
  resolveLocalCwd: () => Promise<string | null>
  readRefPaths: (ref: string) => string[]
}): Promise<Map<string, string>> {
  const installed = new Map<string, string>()
  const layout = input.session?.terminalLayoutsByTabId?.[input.tabId]
  const localOnly = input.session?.localOnlyScrollbackByTabId?.[input.tabId]
  const candidates: { leafId: string; inline: string | null; ref: string | null }[] = []
  for (const leafId of new Set([
    ...Object.keys(localOnly ?? {}),
    ...Object.keys(layout?.buffersByLeafId ?? {}),
    ...Object.keys(layout?.scrollbackRefsByLeafId ?? {})
  ])) {
    if (layout?.ptyIdsByLeafId?.[leafId]) {
      continue
    }
    const inline = localOnly?.[leafId] || layout?.buffersByLeafId?.[leafId] || null
    const ref = inline ? null : layout?.scrollbackRefsByLeafId?.[leafId] || null
    if (inline || ref) {
      candidates.push({ leafId, inline, ref })
    }
  }
  if (candidates.length === 0) {
    return installed
  }
  const cwd = await input.resolveLocalCwd()
  if (cwd === null) {
    return installed
  }
  for (const candidate of candidates) {
    const grid = layout?.lastGridsByLeafId?.[candidate.leafId]
    const validGrid = grid && isValidTerminalHistorySize(grid.cols, grid.rows)
    const sessionId = paneHistorySessionId(
      input.worktreeId,
      makePaneKey(input.tabId, candidate.leafId)
    )
    const dir = paneHistorySessionDir(input.historyRoot, sessionId)
    const result = await runSerialized(dir, () =>
      installLeaf({
        historyRoot: input.historyRoot,
        sessionId,
        dir,
        inline: candidate.inline,
        ref: candidate.ref,
        cwd,
        cols: validGrid ? grid.cols : 80,
        rows: validGrid ? grid.rows : 24,
        readRefPaths: input.readRefPaths
      })
    )
    if (result) {
      installed.set(candidate.leafId, result)
    }
  }
  return installed
}

function runSerialized(dir: string, run: () => Promise<string | null>): Promise<string | null> {
  const existing = installingByDir.get(dir)
  if (existing) {
    return existing
  }
  const pending = run().finally(() => {
    if (installingByDir.get(dir) === pending) {
      installingByDir.delete(dir)
    }
  })
  installingByDir.set(dir, pending)
  return pending
}

async function classifyInstalledPayload(
  historyRoot: string,
  sessionId: string
): Promise<'restorable' | 'empty'> {
  const detection = await new HistoryReader(historyRoot).detectColdRestoreState(sessionId)
  if (
    detection.status === 'restored' &&
    coldRestorePayloadFromInfo(detection.restoreInfo)?.scrollback
  ) {
    return 'restorable'
  }
  if (
    detection.status === 'restored' &&
    (await legacyScrollbackIsAltScreenOnly(historyRoot, sessionId))
  ) {
    return 'empty'
  }
  const entries = await readdir(paneHistorySessionDir(historyRoot, sessionId)).catch(() => null)
  console.warn('[parked-pane-history] refused restore destination', {
    reason: 'parked_pane_history_not_restorable',
    detectionStatus: detection.status,
    entries
  })
  throw new Error('parked_pane_history_not_restorable')
}

async function inspectDestination(
  historyRoot: string,
  sessionId: string,
  dir: string
): Promise<'already-restorable' | 'absent' | 'empty-dir'> {
  if (await isTerminalHistorySessionDirRecoveryProtectedAsync(dir)) {
    throw new Error('parked_pane_history_destination_protected')
  }
  const metaRead = await readTerminalHistoryMetaAsync(historyRoot, sessionId)
  if (metaRead.status === 'unreadable') {
    throw new Error('parked_pane_history_destination_unreadable')
  }
  if (metaRead.status === 'readable') {
    if (metaRead.meta.endedAt !== null) {
      throw new Error('parked_pane_history_destination_ended')
    }
    if ((await classifyInstalledPayload(historyRoot, sessionId)) === 'restorable') {
      return 'already-restorable'
    }
    if (await isTerminalHistorySessionDirRecoveryProtectedAsync(dir)) {
      throw new Error('parked_pane_history_destination_protected')
    }
    await removeTerminalHistorySessionDir(historyRoot, sessionId)
    await syncDirectory(historyRoot)
    return 'absent'
  }
  try {
    const entries = await readdir(dir)
    if (entries.length > 0) {
      throw new Error('parked_pane_history_destination_conflict')
    }
    return 'empty-dir'
  } catch (err) {
    if (isEnoent(err)) {
      return 'absent'
    }
    throw err
  }
}

async function resolveSnapshotPath(
  ref: string,
  readRefPaths: (ref: string) => string[]
): Promise<string | null> {
  for (const candidate of readRefPaths(ref)) {
    try {
      if ((await stat(candidate)).size > 0) {
        return candidate
      }
    } catch (err) {
      if (!isEnoent(err)) {
        throw err
      }
    }
  }
  return null
}

async function installLeaf(plan: LeafInstallPlan): Promise<string | null> {
  const { historyRoot, sessionId, dir } = plan
  const destination = await inspectDestination(historyRoot, sessionId, dir)
  if (destination === 'already-restorable') {
    return sessionId
  }
  if (plan.inline && isAltScreenOnlyLegacyScrollback(plan.inline)) {
    return null
  }
  const sourcePath =
    !plan.inline && plan.ref ? await resolveSnapshotPath(plan.ref, plan.readRefPaths) : null
  if (!plan.inline && !sourcePath) {
    return null
  }
  if (sourcePath && (await isAltScreenOnlyLegacyScrollbackFile(sourcePath))) {
    return null
  }
  await mkdir(historyRoot, { recursive: true, mode: 0o700 })
  const stageName = `.parked-stage-${randomUUID()}`
  const stageDir = join(historyRoot, stageName)
  await mkdir(stageDir, { mode: 0o700 })
  try {
    const scrollbackPath = join(stageDir, 'scrollback.bin')
    if (plan.inline) {
      await writeFileDurable(`${scrollbackPath}.tmp`, scrollbackPath, plan.inline, 0o600)
    } else if (sourcePath) {
      let srcHandle: Awaited<ReturnType<typeof open>>
      try {
        srcHandle = await open(sourcePath, 'r')
      } catch (err) {
        if (isEnoent(err)) {
          await rm(stageDir, { recursive: true, force: true }).catch(() => {})
          return null
        }
        throw err
      }
      try {
        await writeFileDurable(
          `${scrollbackPath}.tmp`,
          scrollbackPath,
          srcHandle.createReadStream(),
          0o600
        )
      } finally {
        await srcHandle.close().catch(() => {})
      }
    }
    const meta = newTerminalHistoryMeta({ cwd: plan.cwd, cols: plan.cols, rows: plan.rows }, null)
    const metaPath = join(stageDir, 'meta.json')
    await writeFileDurable(`${metaPath}.tmp`, metaPath, JSON.stringify(meta), 0o600)
    // Validate staged files before renaming so unrestorable or alt-screen-only payloads never wedge `dir`.
    if ((await classifyInstalledPayload(historyRoot, stageName)) === 'empty') {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {})
      return null
    }
    if (await isTerminalHistorySessionDirRecoveryProtectedAsync(dir)) {
      throw new Error('parked_pane_history_destination_protected')
    }
    if (destination === 'empty-dir') {
      await rmdir(dir)
    }
    await renameFileWithWindowsRetryAsync(stageDir, dir)
    await syncDirectory(historyRoot)
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {})
    throw err
  }
  return sessionId
}
