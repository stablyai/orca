import type { ConversationReadings } from './measured-calls'
import { createHash } from 'node:crypto'
import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import {
  wslGatedLstat,
  wslGatedReaddir
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  openCodeWslPath,
  openCodeWslClient
} from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import {
  ANTIGRAVITY_CHUNK_KINDS,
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

async function isDirectory(path: string, unavailable: Set<string>, affectedPath = path) {
  try {
    return (await wslGatedLstat(path, 'scan')).isDirectory()
  } catch (error) {
    if (!isMissingTranscriptPathError(error)) {
      unavailable.add(affectedPath)
    }
    return false
  }
}

async function entries(path: string, unavailable: Set<string>) {
  if (!(await isDirectory(path, unavailable))) {
    return []
  }
  try {
    return await wslGatedReaddir(path, 'scan')
  } catch (error) {
    if (!isMissingTranscriptPathError(error)) {
      if (!(error instanceof Error && 'code' in error)) {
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
  unavailableSlotParents?: ReadonlySet<string>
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
  return { roots: [...new Set(roots)], listedSlotParents, unavailableSlotParents: unavailable }
}

export type CachedConversation = Awaited<ReturnType<typeof fingerprint>> &
  Source &
  ConversationReadings & { incomplete?: boolean }

export type Source = {
  id: string
  root: string
  path: string
  database: boolean
  cwd: string | null
  chunks?: string[]
  workspaceUnavailable?: boolean
}

async function transcriptSources(
  root: string,
  id: string,
  unavailable: Set<string>,
  fallbackKind?: string
): Promise<Source[]> {
  const conversation = join(root, 'brain', id)
  const system = join(conversation, '.system_generated')
  const logs = join(system, 'logs')
  const sources: Source[] = []
  if (
    !(await isDirectory(conversation, unavailable)) ||
    !(await isDirectory(system, unavailable))
  ) {
    return sources
  }
  const contents = await entries(logs, unavailable)
  const chunks = join(logs, 'chunks')
  const hasChunks = contents.some((item) => item.name === 'chunks' && item.isDirectory())
  for (const kind of fallbackKind ? [fallbackKind] : ANTIGRAVITY_CHUNK_KINDS) {
    const name = `${kind}.jsonl`
    if (!fallbackKind && contents.some((item) => item.name === name && item.isFile())) {
      sources.push({ id, root, path: join(logs, name), database: false, cwd: null })
      continue
    }
    const path = join(chunks, kind)
    // A sibling kind served by its current standalone log must not replay stale chunks.
    if (!hasChunks || !(await isDirectory(chunks, unavailable, path))) {
      continue
    }
    const files = (await entries(path, unavailable))
      .filter((item) => item.isFile() && isAntigravityChunkFileName(item.name))
      .map((item) => item.name)
      .sort(compareAntigravityChunkFileNames)
    if (files.length) {
      sources.push({ id, root, path, chunks: files, database: false, cwd: null })
    }
  }
  return sources
}

export async function fallbackChunks(
  source: Source
): Promise<Source | { unavailablePath: string } | null> {
  if (source.database || source.chunks) {
    return null
  }
  const brain = join(source.root, 'brain')
  const logs = join(brain, source.id, '.system_generated', 'logs')
  const kind = ANTIGRAVITY_CHUNK_KINDS.find((name) => source.path === join(logs, `${name}.jsonl`))
  if (!kind) {
    return null
  }
  const unavailable = new Set<string>()
  if ((await isDirectory(source.root, unavailable)) && (await isDirectory(brain, unavailable))) {
    const [series] = await transcriptSources(source.root, source.id, unavailable, kind)
    if (series) {
      return { ...series, cwd: source.cwd }
    }
  }
  return unavailable.size ? { unavailablePath: join(logs, 'chunks', kind) } : null
}

export async function discoverSources(
  roots: string[],
  unavailable: Set<string>,
  signal?: AbortSignal
): Promise<Map<string, Source[]>> {
  const sources = new Map<string, Source[]>()
  for (const root of roots) {
    signal?.throwIfAborted()
    if (!(await isDirectory(root, unavailable))) {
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
      signal?.throwIfAborted()
      candidates.push(...(await transcriptSources(root, entry.name, unavailable)))
    }
    const ids = [...new Set(candidates.map((source) => source.id))]
    let workspaceUnavailable = false
    let workspaces = new Map<string, string>()
    const dbPath = join(root, 'conversation_summaries.db')
    const wsl = openCodeWslPath(dbPath)
    if (ids.length && (wsl || isSqliteAvailable())) {
      try {
        if (!(await wslGatedLstat(dbPath, 'scan')).isFile()) {
          throw new Error('Expected a regular summary database')
        }
        if (wsl) {
          const client = await openCodeWslClient(wsl.distro, dbPath, signal)
          try {
            for (let offset = 0; offset < ids.length; offset += 2000) {
              const rows = await client.readAntigravitySummaryWorkspaces(
                {
                  dbPath: wsl.linuxPath,
                  conversationIds: ids.slice(offset, offset + 2000)
                },
                signal
              )
              if (!rows) {
                workspaceUnavailable = true
              }
              for (const [id, cwd] of rows ?? []) {
                workspaces.set(id, cwd)
              }
            }
          } finally {
            await client.closeAntigravitySummaryWorkspaces(wsl.linuxPath)
          }
        } else {
          const rows = readAntigravitySummaryWorkspacesByIds(dbPath, ids)
          workspaceUnavailable = rows === null
          workspaces = new Map(rows)
        }
      } catch (error) {
        signal?.throwIfAborted()
        workspaceUnavailable = !isMissingTranscriptPathError(error)
      }
    }
    for (const source of candidates) {
      source.workspaceUnavailable = workspaceUnavailable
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
  if (source.chunks) {
    if (!main.isDirectory()) {
      return null
    }
    let mtimeMs = 0
    let size = 0
    const hash = createHash('sha256')
    for (const name of source.chunks) {
      const file = await wslGatedLstat(join(source.path, name), 'scan')
      if (!file.isFile()) {
        return null
      }
      hash.update(JSON.stringify([name, file.ino, file.ctimeMs, file.mtimeMs, file.size]))
      mtimeMs = Math.max(mtimeMs, file.mtimeMs)
      size += file.size
    }
    return { mtimeMs, size, walSize: 0, walMtimeMs: 0, fileIdentity: hash.digest('hex') }
  }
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
    walMtimeMs: wal?.size ? wal.mtimeMs : 0,
    fileIdentity: JSON.stringify([main.dev, main.ino, main.ctimeMs, wal?.ino, wal?.ctimeMs])
  }
}
