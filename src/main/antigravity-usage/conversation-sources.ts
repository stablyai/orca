import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import {
  wslGatedLstat,
  wslGatedReaddir,
  wslGatedStat
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import {
  openCodeWslPath,
  openCodeWslClient
} from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import {
  ANTIGRAVITY_CHUNK_KINDS,
  ANTIGRAVITY_FULL_TRANSCRIPT_FILE,
  ANTIGRAVITY_TRANSCRIPT_FILE,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName
} from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  ANTIGRAVITY_ACP_HOME,
  ANTIGRAVITY_HISTORY_ROOTS
} from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { isSqliteAvailable } from '../sqlite/sync-database'
import { readAntigravitySummaryWorkspacesByIds } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-summaries-db-query'

async function entries(path: string, unavailable?: Set<string>) {
  try {
    return await wslGatedReaddir(path, 'scan')
  } catch (error) {
    if (!isMissingTranscriptPathError(error)) {
      if (
        !(
          error instanceof WslTranscriptFsError ||
          (error instanceof Error &&
            'code' in error &&
            (error.code === 'EACCES' || error.code === 'EPERM'))
        )
      ) {
        throw error
      }
      unavailable?.add(path)
    }
    return []
  }
}

async function slotRoots(parent: string): Promise<string[]> {
  return (await entries(parent))
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(parent, entry.name))
    .sort()
}

export async function conversationRoots(userData: string, wslHomes: string[]): Promise<string[]> {
  const homes = [
    ...new Set([
      ...(process.env.GEMINI_HOME ? [process.env.GEMINI_HOME] : []),
      join(homedir(), '.gemini')
    ]),
    ...wslHomes.map((home) => join(home, '.gemini'))
  ]
  const managed = [join(userData, 'antigravity-agy-chat'), join(userData, 'antigravity-chat')]
  const roots = await slotRoots(join(userData, 'agy-sessions'))
  for (const home of [...homes, ...managed]) {
    roots.push(
      ...(await slotRoots(join(home, 'sessions'))),
      ...[...ANTIGRAVITY_HISTORY_ROOTS, ANTIGRAVITY_ACP_HOME].map((name) => join(home, name))
    )
  }
  return [...new Set([...roots, ...homes.map((home) => join(home, 'antigravity-backup'))])]
}

export type Source = {
  id: string
  root: string
  path: string
  database: boolean
  cwd: string | null
  series?: string
}
async function transcriptSources(
  root: string,
  id: string,
  unavailable: Set<string>
): Promise<Source[]> {
  const system = join(root, 'brain', id, '.system_generated')
  const logs = join(system, 'logs')
  const sources: Source[] = []
  try {
    if (
      !(await wslGatedLstat(system, 'scan')).isDirectory() ||
      !(await wslGatedLstat(logs, 'scan')).isDirectory()
    ) {
      return sources
    }
  } catch (error) {
    if (!isMissingTranscriptPathError(error)) {
      unavailable.add(system)
    }
    return sources
  }
  const contents = await entries(logs, unavailable)
  for (const name of [ANTIGRAVITY_FULL_TRANSCRIPT_FILE, ANTIGRAVITY_TRANSCRIPT_FILE]) {
    if (contents.some((item) => item.name === name && item.isFile())) {
      sources.push({ id, root, path: join(logs, name), database: false, cwd: null })
    }
  }
  if (contents.some((item) => item.name === 'chunks' && item.isDirectory())) {
    const chunks = join(logs, 'chunks')
    const dirs = await entries(chunks, unavailable)
    for (const kind of ANTIGRAVITY_CHUNK_KINDS) {
      if (!dirs.some((item) => item.name === kind && item.isDirectory())) {
        continue
      }
      const series = join(chunks, kind)
      const files = (await entries(series, unavailable))
        .filter((item) => item.isFile() && isAntigravityChunkFileName(item.name))
        .sort((a, b) => compareAntigravityChunkFileNames(b.name, a.name))
      for (const file of files) {
        sources.push({
          id,
          root,
          path: join(series, file.name),
          series,
          database: false,
          cwd: null
        })
      }
    }
  }
  return sources
}

export async function discoverSources(
  roots: string[],
  unavailable: Set<string>
): Promise<Map<string, Source[]>> {
  const sources = new Map<string, Source[]>()
  for (const root of roots) {
    const dbDir = join(root, 'conversations')
    const brain = join(root, 'brain')
    const candidates: Source[] = []
    for (const entry of await entries(dbDir, unavailable)) {
      if (entry.isFile() && entry.name.endsWith('.db')) {
        candidates.push({
          id: entry.name.slice(0, -3),
          root,
          path: join(dbDir, entry.name),
          database: true,
          cwd: null
        })
      }
    }
    for (const entry of await entries(brain, unavailable)) {
      if (!entry.isDirectory()) {
        continue
      }
      candidates.push(...(await transcriptSources(root, entry.name, unavailable)))
    }
    const ids = [...new Set(candidates.map((source) => source.id))]
    let workspaces = new Map<string, string>()
    const dbPath = join(root, 'conversation_summaries.db')
    const wsl = openCodeWslPath(dbPath)
    if (ids.length && (wsl || isSqliteAvailable())) {
      try {
        if (wsl) {
          const client = await openCodeWslClient(wsl.distro, dbPath)
          try {
            for (let offset = 0; offset < ids.length; offset += 2000) {
              const rows = await client.readAntigravitySummaryWorkspaces({
                dbPath: wsl.linuxPath,
                conversationIds: ids.slice(offset, offset + 2000)
              })
              for (const [id, cwd] of rows ?? []) {
                workspaces.set(id, cwd)
              }
            }
          } finally {
            await client.closeAntigravitySummaryWorkspaces(wsl.linuxPath)
          }
        } else {
          workspaces = new Map(readAntigravitySummaryWorkspacesByIds(dbPath, ids))
        }
      } catch {
        /* The summaries index is optional. */
      }
    }
    for (const source of candidates) {
      source.cwd = workspaces.get(source.id) ?? null
      const group = sources.get(source.id) ?? []
      group.push(source)
      sources.set(source.id, group)
    }
  }
  return sources
}

export async function fingerprint(source: Source) {
  const main = await wslGatedStat(source.path, 'scan')
  const wal = source.database
    ? await wslGatedStat(`${source.path}-wal`, 'scan').catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null
        }
        throw error
      })
    : null
  return {
    mtimeMs: main.mtimeMs,
    size: main.size,
    walSize: wal?.size ?? 0,
    walMtimeMs: wal?.size ? wal.mtimeMs : 0
  }
}
