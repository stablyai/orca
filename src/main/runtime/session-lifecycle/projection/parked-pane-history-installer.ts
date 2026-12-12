import { chmod, copyFile, mkdir, open, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { isValidTerminalHistorySize } from '../../../daemon/history/restoration/terminal-history-dimensions'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import type { SessionMeta } from '../../../daemon/history/storage/terminal-history-metadata'
import { writeFileDurable } from '../../../filesystem/durable-file-write'
import { paneHistorySessionId } from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'

const installingByDir = new Map<string, Promise<boolean>>()

const isEnoent = (err: unknown): boolean =>
  err instanceof Error && 'code' in err && err.code === 'ENOENT'

const hasNonEmpty = (record: Record<string, string> | undefined): boolean =>
  record !== undefined && Object.values(record).some((value) => value.length > 0)

export function hasParkedTabHistory(
  session:
    | Pick<WorkspaceSessionState, 'localOnlyScrollbackByTabId' | 'terminalLayoutsByTabId'>
    | null
    | undefined,
  tabId: string
): boolean {
  const layout = session?.terminalLayoutsByTabId?.[tabId]
  return Boolean(
    session &&
    (hasNonEmpty(session.localOnlyScrollbackByTabId?.[tabId]) ||
      hasNonEmpty(layout?.buffersByLeafId) ||
      hasNonEmpty(layout?.scrollbackRefsByLeafId))
  )
}

/** Installs every unbound parked leaf of `tabId` as an interrupted daemon history session. */
export async function installParkedPaneHistory(input: {
  historyRoot: string
  worktreeId: string
  tabId: string
  session: WorkspaceSessionState
  cwd: string
  readRefPaths: (ref: string) => string[]
  now?: number
}): Promise<boolean> {
  const layout = input.session.terminalLayoutsByTabId?.[input.tabId]
  const localOnly = input.session.localOnlyScrollbackByTabId?.[input.tabId]
  const leafIds = new Set([
    ...Object.keys(localOnly ?? {}),
    ...Object.keys(layout?.buffersByLeafId ?? {}),
    ...Object.keys(layout?.scrollbackRefsByLeafId ?? {})
  ])
  const now = input.now ?? Date.now()
  let installedAny = false
  for (const leafId of leafIds) {
    if (layout?.ptyIdsByLeafId?.[leafId]) {
      continue
    }
    const inline = localOnly?.[leafId] || layout?.buffersByLeafId?.[leafId] || null
    const ref = inline ? null : (layout?.scrollbackRefsByLeafId?.[leafId] ?? null)
    if (!inline && !ref) {
      continue
    }
    const grid = layout?.lastGridsByLeafId?.[leafId]
    const validGrid = grid && isValidTerminalHistorySize(grid.cols, grid.rows)
    const sessionId = paneHistorySessionId(input.worktreeId, makePaneKey(input.tabId, leafId))
    const dir = join(input.historyRoot, getHistorySessionDirName(sessionId))
    const installed = await runSerialized(dir, () =>
      installLeaf(
        dir,
        inline,
        ref,
        input.cwd,
        validGrid ? grid.cols : 80,
        validGrid ? grid.rows : 24,
        now,
        input.readRefPaths
      )
    )
    installedAny ||= installed
  }
  return installedAny
}

function runSerialized(dir: string, run: () => Promise<boolean>): Promise<boolean> {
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

async function installLeaf(
  dir: string,
  inline: string | null,
  ref: string | null,
  cwd: string,
  cols: number,
  rows: number,
  now: number,
  readRefPaths: (ref: string) => string[]
): Promise<boolean> {
  const metaPath = join(dir, 'meta.json')
  try {
    await stat(metaPath)
    return true
  } catch (err) {
    if (!isEnoent(err)) {
      throw err
    }
  }
  let sourcePath: string | null = null
  if (!inline && ref) {
    for (const candidate of readRefPaths(ref)) {
      try {
        if ((await stat(candidate)).size > 0) {
          sourcePath = candidate
          break
        }
      } catch (err) {
        if (!isEnoent(err)) {
          throw err
        }
      }
    }
    if (!sourcePath) {
      return false
    }
  }
  // A crash before meta.json left no session yet; redo the folder whole.
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const scrollbackPath = join(dir, 'scrollback.bin')
  if (inline) {
    await writeFileDurable(`${scrollbackPath}.tmp`, scrollbackPath, inline, 0o600)
  } else if (sourcePath) {
    const tmpPath = `${scrollbackPath}.tmp`
    try {
      await copyFile(sourcePath, tmpPath)
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
      if (isEnoent(err)) {
        return false
      }
      throw err
    }
    await chmod(tmpPath, 0o600).catch(() => {})
    const handle = await open(tmpPath, 'r+').catch(() => null)
    try {
      await handle?.sync().catch(() => {})
    } finally {
      await handle?.close().catch(() => {})
    }
    await renameFileWithWindowsRetryAsync(tmpPath, scrollbackPath)
  }
  const meta: SessionMeta = {
    cwd,
    cols,
    rows,
    startedAt: new Date(now).toISOString(),
    // Why null: only an unended session cold-restores; this parked pane has not started yet.
    endedAt: null,
    exitCode: null
  }
  // Why last: meta.json is what makes the folder a session, and writeFileDurable syncs the folder.
  await writeFileDurable(`${metaPath}.tmp`, metaPath, JSON.stringify(meta), 0o600)
  return true
}
