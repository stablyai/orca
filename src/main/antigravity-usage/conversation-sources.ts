import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import {
  wslGatedLstat,
  wslGatedReaddir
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
  ANTIGRAVITY_HISTORY_ROOTS,
  ANTIGRAVITY_USAGE_ROOTS
} from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { isSqliteAvailable } from '../sqlite/sync-database'
import { readAntigravitySummaryWorkspacesByIds } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-summaries-db-query'

async function entries(path: string, unavailable: Set<string>) {
  try {
    if (!(await wslGatedLstat(path, 'scan')).isDirectory()) {
      return []
    }
    return await wslGatedReaddir(path, 'scan')
  } catch (error) {
    if (!isMissingTranscriptPathError(error)) {
      if (
        !(
          error instanceof WslTranscriptFsError ||
          (error instanceof Error &&
            'code' in error &&
            (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EIO'))
        )
      ) {
        throw error
      }
      unavailable.add(path)
    }
    return []
  }
}

export type ConversationRoots = {
  roots: string[]
  listedSlotParents: Set<string>
}

export async function conversationRoots(
  userData: string,
  wslHomes: string[]
): Promise<ConversationRoots> {
  const homes = [
    ...new Set([
      ...(process.env.GEMINI_HOME ? [process.env.GEMINI_HOME] : []),
      join(homedir(), '.gemini')
    ]),
    ...wslHomes.map((home) => join(home, '.gemini'))
  ]
  const managed = [join(userData, 'antigravity-agy-chat'), join(userData, 'antigravity-chat')]
  const roots: string[] = []
  const listedSlotParents = new Set<string>()
  const unavailable = new Set<string>()
  const parents = [
    join(userData, 'agy-sessions'),
    ...[...homes, ...managed].map((home) => join(home, 'sessions'))
  ]
  for (const parent of parents) {
    const slots = await entries(parent, unavailable)
    if (!unavailable.has(parent)) {
      listedSlotParents.add(parent)
    }
    roots.push(
      ...slots
        .filter((slot) => slot.isDirectory())
        .map((slot) => join(parent, slot.name))
        .sort()
    )
  }
  for (const home of homes) {
    roots.push(...ANTIGRAVITY_USAGE_ROOTS.map((name) => join(home, name)))
  }
  for (const home of managed) {
    roots.push(
      ...[...ANTIGRAVITY_HISTORY_ROOTS, ANTIGRAVITY_ACP_HOME].map((name) => join(home, name))
    )
  }
  return { roots: [...new Set(roots)], listedSlotParents }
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
  const conversation = join(root, 'brain', id)
  const system = join(conversation, '.system_generated')
  const logs = join(system, 'logs')
  const sources: Source[] = []
  try {
    if (
      !(await wslGatedLstat(conversation, 'scan')).isDirectory() ||
      !(await wslGatedLstat(system, 'scan')).isDirectory()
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
    try {
      if (!(await wslGatedLstat(root, 'scan')).isDirectory()) {
        continue
      }
    } catch (error) {
      if (!isMissingTranscriptPathError(error)) {
        unavailable.add(root)
      }
      continue
    }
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
        if (!(await wslGatedLstat(dbPath, 'scan')).isFile()) {
          throw new Error('Expected a regular summary database')
        }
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
  const main = await wslGatedLstat(source.path, 'scan')
  if (!main.isFile()) {
    return null
  }
  const wal = source.database
    ? await wslGatedLstat(`${source.path}-wal`, 'scan').catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null
        }
        throw error
      })
    : null
  if (wal && !wal.isFile()) {
    return null
  }
  return {
    mtimeMs: main.mtimeMs,
    size: main.size,
    walSize: wal?.size ?? 0,
    walMtimeMs: wal?.size ? wal.mtimeMs : 0
  }
}
