import { watch } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { updateCodaSessionTitle } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { displayNameUpdatePinsLabel } from '../../shared/worktree/metadata/display-name-provenance'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { HostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'

/**
 * Session title bridge between Coda and Orca.
 *
 * Contract (mirrors ~/.coda/extensions/rename.ts):
 * - `~/.coda/sessions/<id>.json` carries `custom_title` (the Orca AI Vault reads it).
 * - `~/.coda/coda.db` table `sessions` column `title` (what Coda's own UI reads).
 *
 * Coda -> Orca: a watcher on the sessions directory applies `custom_title` changes to the
 * workspace the live session is attached to (resolved through the hook server's status rows).
 * Orca -> Coda: `writeCodaSessionTitle` writes both sides, so Coda's own UI sees the rename.
 */

const MAX_TITLE_LENGTH = 120

export type CodaSessionTitleBridgeLogger = {
  warn: (message: string, meta?: unknown) => void
}

export type CodaSessionTitleBridgeDeps = {
  /** Hook server status rows: the one live (agent, session_id) -> worktreeId mapping. */
  getProviderSessionSourceRowsForSessionId: (sessionId: string) => AgentStatusIpcPayload[]
  getWorktreeMeta: (worktreeId: string) => WorktreeMeta | undefined
  setWorktreeMeta: (target: HostWorktreeTarget, meta: Partial<WorktreeMeta>) => void
  notifyWorktreesChanged: (repoId: string) => void
  /** Folder workspaces (`folder:<id>`) keep their label in the folderWorkspaces domain. */
  getFolderWorkspace?: (folderWorkspaceId: string) => { name?: string | null } | undefined
  updateFolderWorkspace?: (
    folderWorkspaceId: string,
    meta: {
      name?: string
      pendingFirstAgentMessageRename?: boolean
      firstAgentMessageRenameError?: string | null
    }
  ) => void
  notifyFolderWorkspaceChanged?: () => void
  /** Where the bridge writes its debug log; defaults to ~/.orca/logs (real home) in production. */
  logDir?: string
  logger?: CodaSessionTitleBridgeLogger
}

/** Uninstaller matching the core's `(() => void) | null` lifecycle-slot convention. */
export type CodaSessionTitleWatcher = () => void

function getCodaHome(): string {
  return process.env.CODA_HOME?.trim() || join(homedir(), '.coda')
}

function getSessionsDir(): string {
  return join(getCodaHome(), 'sessions')
}

function getDbPath(): string {
  return join(getCodaHome(), 'coda.db')
}

export function sanitizeCodaTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH)
}

type CodaBridgeRecord = {
  id?: unknown
  custom_title?: unknown
  working_dir?: unknown
  created_at?: unknown
  updated_at?: unknown
  messages?: unknown
}

async function readBridgeRecord(sessionId: string): Promise<CodaBridgeRecord | null> {
  try {
    const record: CodaBridgeRecord = JSON.parse(
      await readFile(join(getSessionsDir(), `${sessionId}.json`), 'utf-8')
    )
    return record
  } catch {
    return null
  }
}

/** The session's bridge title, or null when the file is missing, undecodable or titleless. */
export async function readCodaSessionTitle(sessionId: string): Promise<string | null> {
  const title = (await readBridgeRecord(sessionId))?.custom_title
  return typeof title === 'string' && title.trim().length > 0 ? title : null
}

async function writeBridgeFile(sessionId: string, title: string): Promise<void> {
  const sessionsDir = getSessionsDir()
  await mkdir(sessionsDir, { recursive: true })
  const filePath = join(sessionsDir, `${sessionId}.json`)
  let record: CodaBridgeRecord = {}
  try {
    const existing: CodaBridgeRecord | null = JSON.parse(await readFile(filePath, 'utf-8'))
    record = existing ?? {}
  } catch {
    // A missing or undecodable file is rewritten from scratch.
  }
  const next: CodaBridgeRecord = {
    ...record,
    id: sessionId,
    custom_title: title,
    updated_at: Date.now()
  }
  await writeFile(filePath, JSON.stringify(next, null, 2), 'utf-8')
}

async function updateCodaDbTitle(
  sessionId: string,
  title: string,
  logger: CodaSessionTitleBridgeLogger | undefined
): Promise<boolean> {
  try {
    const changes = await updateCodaSessionTitle(getDbPath(), sessionId, title)
    return changes !== null && changes > 0
  } catch (error) {
    logger?.warn('coda.db title update failed', { sessionId, error: String(error) })
    return false
  }
}

const CODA_SESSION_ID = /^[0-9a-f-]{16,64}$/i

/** Orca -> Coda: writes the bridge file and Coda's own title. A coda.db miss is not a
 *  failure: the bridge file is the integration contract; coda.db only serves Coda's UI. */
export async function writeCodaSessionTitle(
  sessionId: string,
  title: string,
  options?: { logger?: CodaSessionTitleBridgeLogger }
): Promise<{ ok: boolean; error?: string }> {
  if (!CODA_SESSION_ID.test(sessionId)) {
    return { ok: false, error: 'invalid session id' }
  }
  const sanitized = sanitizeCodaTitle(title)
  if (!sanitized) {
    return { ok: false, error: 'empty title' }
  }
  try {
    await writeBridgeFile(sessionId, sanitized)
  } catch (error) {
    return { ok: false, error: `bridge file write failed: ${String(error)}` }
  }
  await updateCodaDbTitle(sessionId, sanitized, options?.logger)
  return { ok: true }
}

export type CodaSessionTitleStatusRows = {
  agentType?: string
  worktreeId?: string
  providerSession?: { id?: string }
}

/** Orca -> Coda: renames the live Coda session attached to `worktreeId`, if any. Reads the
 *  hook server's status rows; a workspace without a live Coda session renames nothing. */
export async function renameCodaSessionForWorktree(
  worktreeId: string,
  title: string,
  statusRows: readonly CodaSessionTitleStatusRows[],
  options?: { logger?: CodaSessionTitleBridgeLogger }
): Promise<void> {
  const sanitized = sanitizeCodaTitle(title)
  if (!sanitized) {
    return
  }
  for (const row of statusRows) {
    if (row.agentType !== 'coda' || row.worktreeId !== worktreeId) {
      continue
    }
    const sessionId = row.providerSession?.id
    if (!sessionId) {
      continue
    }
    const written = await writeCodaSessionTitle(sessionId, sanitized, options)
    if (!written.ok) {
      options?.logger?.warn('coda session rename failed', {
        sessionId,
        error: written.error
      })
    }
  }
}

/** Coda -> Orca: watches the sessions directory and applies `custom_title` changes to the
 *  workspace the live Coda session is attached to. Files are read on every event; the last
 *  seen title per session id dedupes rewrite noise (Coda refreshes `updated_at` on activity). */
export function startCodaSessionTitleWatcher(
  deps: CodaSessionTitleBridgeDeps
): CodaSessionTitleWatcher {
  const lastTitles = new Map<string, string | null>()
  let disposed = false
  const logDir = deps.logDir ?? join(homedir(), '.orca', 'logs')
  void mkdir(logDir, { recursive: true }).catch(() => {
    // Log dir is best-effort; console logging still works without it.
  })
  const log = (message: string, meta?: Record<string, unknown>): void => {
    const line = `[${new Date().toISOString()}] ${message}${meta ? ` ${JSON.stringify(meta)}` : ''}`
    deps.logger?.warn(message, meta)
    appendFile(join(logDir, 'coda-title-bridge.log'), `${line}\n`, { flag: 'a' }).catch(() => {
      // Log file is best-effort; console logging already happened above.
    })
  }
  const applyTitle = (sessionId: string, title: string | null): void => {
    if (disposed) {
      return
    }
    if (!title) {
      return
    }
    if (lastTitles.get(sessionId) === title) {
      return
    }
    log('coda title bridge: title change detected', { sessionId, title })
    const rows = deps.getProviderSessionSourceRowsForSessionId(sessionId)
    const worktreeId = rows.find((row) => row.agentType === 'coda' && row.worktreeId)?.worktreeId
    if (!worktreeId) {
      log('coda title bridge: no live session for id', {
        sessionId,
        rowCount: rows.length
      })
      return
    }
    const scope = parseWorkspaceKey(worktreeId)
    if (scope?.type === 'folder') {
      const folder = deps.getFolderWorkspace?.(scope.folderWorkspaceId)
      if (!folder) {
        log('coda title bridge: folder workspace not found', {
          worktreeId,
          folderWorkspaceId: scope.folderWorkspaceId
        })
        return
      }
      if (folder.name === title) {
        lastTitles.set(sessionId, title)
        return
      }
      try {
        const updated = deps.updateFolderWorkspace?.(scope.folderWorkspaceId, {
          name: title,
          pendingFirstAgentMessageRename: false,
          firstAgentMessageRenameError: null
        })
        deps.notifyFolderWorkspaceChanged?.()
        lastTitles.set(sessionId, title)
        log('coda title bridge: folder workspace renamed', {
          worktreeId,
          updated: updated !== null && updated !== undefined
        })
      } catch (error) {
        log('coda title bridge: folder rename failed', {
          worktreeId,
          error: String(error)
        })
      }
      return
    }
    const meta = deps.getWorktreeMeta(worktreeId)
    if (!meta || meta.displayName === title) {
      lastTitles.set(sessionId, title)
      return
    }
    try {
      deps.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'local' }), {
        displayName: title,
        displayNameIsPinned: displayNameUpdatePinsLabel(title),
        pendingFirstAgentMessageRename: false,
        firstAgentMessageRenameError: null
      })
      deps.notifyWorktreesChanged(getRepoIdFromWorktreeId(worktreeId))
      lastTitles.set(sessionId, title)
    } catch (error) {
      deps.logger?.warn('coda title apply failed', { worktreeId, error: String(error) })
    }
  }
  const ingestFile = (filePath: string): void => {
    const sessionId = basename(filePath, '.json')
    if (!sessionId) {
      return
    }
    readBridgeRecord(sessionId)
      .then((record) => {
        const title = typeof record?.custom_title === 'string' ? record.custom_title : null
        applyTitle(sessionId, title)
      })
      .catch(() => {})
  }
  const sessionsDir = getSessionsDir()
  let activeWatcher: ReturnType<typeof watch> | null = null
  void mkdir(sessionsDir, { recursive: true })
    .then(async () => {
      if (disposed) {
        return
      }
      // Apply titles written while the watcher was not yet active (or Orca was closed).
      for (const entry of await readdir(sessionsDir)) {
        if (entry.endsWith('.json')) {
          ingestFile(join(sessionsDir, entry))
        }
      }
      if (activeWatcher !== null) {
        return
      }
      activeWatcher = watch(sessionsDir, { persistent: false }, (_event, filename) => {
        // Node's fs.watch types declare filename as string-only here; guard anyway for runtime Buffers.
        const name = typeof filename === 'string' ? filename : null
        if (!name?.endsWith('.json')) {
          return
        }
        ingestFile(join(sessionsDir, name))
      })
    })
    .catch((error) => {
      deps.logger?.warn('coda sessions watcher failed to start', { error: String(error) })
    })
  return () => {
    disposed = true
    activeWatcher?.close()
  }
}
