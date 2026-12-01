import { open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { extractString } from '../../../../shared/text/trimmed-string'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readCodexRolloutBytes } from '../../../native-chat/transcript-history/codex/codex-rollout-history-stream'
import { splitTranscriptStreamLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import type { CodexRolloutRoot } from './codex-rollout-folder-relists'
import {
  linksIntoWsl,
  lstatUnlessAbsent,
  pathCrossesIntoWsl,
  statUnlessAbsent
} from './codex-rollout-path-probes'

const SESSION_META_MAX_BYTES = 16 * 1024 * 1024
const HEAD_BYTES = 64 * 1024
// Brand-new rollouts briefly lack a header while Codex collects git info; past 5 s skip per file.
const UNFINISHED_HEADER_BLOCK_MS = 5000
const UNFINISHED_HEADER_GRACE_MS = 10 * 60 * 1000

/**
 * A header's base, cacheable once session metadata (or the first response) was read.
 * 'unreadable': it never will be (no access, or not a rollout Codex can decode either).
 * 'failed': this read failed and a later one may not. 'vanished': gone since it was listed.
 */
export type HeaderBase =
  | { base: string | null; settled: boolean }
  | 'unreadable'
  | 'failed'
  | 'vanished'

const LASTING_READ_ERRORS = new Set(['EACCES', 'EPERM', 'EISDIR'])

// Fields Codex's SessionMeta can't parse without; a header missing one is skipped like Codex does.
const REQUIRED_META_FIELDS = ['session_id', 'id', 'timestamp', 'cwd', 'originator', 'cli_version']

/**
 * What one line settles: a base, no base (a complete header naming none, or the first response),
 * or nothing (read on). Any session_meta naming a base counts, even one Codex would skip: keeping
 * a parent too many loses nothing.
 */
function settleLine(line: string): { base: string | null } | undefined {
  const record = parseJsonObject(line)
  const payload = asRecord(record?.payload)
  if (!payload) {
    return undefined
  }
  if (record?.type === 'session_meta') {
    const base = extractString(asRecord(payload.history_base)?.thread_id)?.toLowerCase()
    if (base) {
      return { base }
    }
    const complete = REQUIRED_META_FIELDS.every((field) => typeof payload[field] === 'string')
    return complete ? { base: null } : undefined
  }
  return record?.type === 'response_item' && typeof payload.type === 'string'
    ? { base: null }
    : undefined
}

/** Like Codex's metadata reader: lines before a header are skipped until a response item. */
async function streamHistoryBase(path: string): Promise<HeaderBase> {
  let completeLines = false
  let trailingComplete = true
  for await (const { line, terminated } of splitTranscriptStreamLines(
    readCodexRolloutBytes(path),
    SESSION_META_MAX_BYTES
  )) {
    const settled = line.trim() ? settleLine(line) : undefined
    if (settled) {
      return { ...settled, settled: true }
    }
    completeLines ||= terminated
    trailingComplete = terminated || !line.trim()
  }
  // Codex writes session_meta first, in one write: finished lines without it never become a fork.
  // A line still being written could be that header, so it settles nothing yet.
  return { base: null, settled: completeLines && trailingComplete }
}

export async function readHistoryBase(path: string): Promise<HeaderBase> {
  try {
    if (!path.endsWith('.zst')) {
      // Most headers fit one read: no stream or line framing for those.
      const handle = await open(path, 'r')
      const head = Buffer.allocUnsafe(HEAD_BYTES)
      const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0).finally(() => handle.close())
      const lines = head.subarray(0, bytesRead).toString('utf8').split('\n')
      // The last piece may be cut off by the read: only whole lines settle here.
      for (const line of lines.slice(0, -1)) {
        const settled = line.trim() ? settleLine(line) : undefined
        if (settled) {
          return { ...settled, settled: true }
        }
      }
    }
    return await streamHistoryBase(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'vanished'
    }
    const code = error instanceof Error && 'code' in error ? String(error.code) : null
    // A system error with any other code can pass; one without a code is a decode failure.
    return !code || LASTING_READ_ERRORS.has(code) ? 'unreadable' : 'failed'
  }
}

const ROLLOUT_DATE_PATTERN = /^rollout-(\d{4})-(\d{2})-(\d{2})T/

/**
 * Reads a rollout's header, probing its in-place `.zst`/plain twin and exact dated/archive
 * destinations across `roots` if the file vanished (compressed, archived, or unarchived mid-walk).
 */
export async function readHistoryBaseOrMoved(
  path: string,
  roots: readonly CodexRolloutRoot[]
): Promise<{ header: HeaderBase; path: string }> {
  const header = await readHistoryBase(path)
  if (header !== 'vanished') {
    return { header, path }
  }
  const plainName = basename(path).replace(/\.zst$/, '')
  const dateMatch = ROLLOUT_DATE_PATTERN.exec(plainName)
  const candidates = new Set<string>([path.endsWith('.zst') ? path.slice(0, -4) : `${path}.zst`])
  for (const root of roots) {
    if (root.archive) {
      candidates.add(join(root.path, plainName))
      candidates.add(join(root.path, `${plainName}.zst`))
    } else if (dateMatch) {
      const folder = join(root.path, dateMatch[1], dateMatch[2], dateMatch[3])
      candidates.add(join(folder, plainName))
      candidates.add(join(folder, `${plainName}.zst`))
    }
  }
  candidates.delete(path)
  for (const candidate of candidates) {
    if (await pathCrossesIntoWsl(candidate)) {
      continue
    }
    const entry = await lstatUnlessAbsent(candidate)
    if (entry === undefined) {
      return { header: 'failed', path: candidate }
    }
    if (!entry) {
      continue
    }
    if (entry.isSymbolicLink()) {
      if (await linksIntoWsl(candidate)) {
        continue
      }
      const target = await statUnlessAbsent(candidate)
      if (target === undefined) {
        return { header: 'failed', path: candidate }
      }
      if (!target?.isFile()) {
        continue
      }
    } else if (!entry.isFile()) {
      continue
    }
    const movedHeader = await readHistoryBase(candidate)
    if (movedHeader !== 'vanished') {
      return { header: movedHeader, path: candidate }
    }
  }
  return { header: 'vanished', path }
}

export type PendingRolloutStat = { path: string; size: number; mtimeMs: number }

export type RolloutHeaderStatus =
  | { kind: 'settled'; base: string | null }
  | { kind: 'vanished' }
  | { kind: 'headerless' }
  | { kind: 'blocking' }
  | { kind: 'unfinished'; statPath: string; size: number; mtimeMs: number }

/** Checks whether a pending unfinished rollout changed on disk, guarding WSL link boundaries. */
export async function checkPendingRolloutStat(
  path: string,
  prev: PendingRolloutStat | undefined
): Promise<'wsl' | 'changed' | 'unchanged'> {
  const statPath = prev?.path ?? path
  if (
    (await pathCrossesIntoWsl(path)) ||
    (statPath !== path && (await pathCrossesIntoWsl(statPath)))
  ) {
    return 'wsl'
  }
  const entry = await statUnlessAbsent(statPath)
  if (!entry || entry.size !== prev?.size || entry.mtimeMs !== prev?.mtimeMs) {
    return 'changed'
  }
  return 'unchanged'
}

/** Classifies a rollout header, re-probing moved destinations if it vanishes mid-read. */
export async function readRolloutHeaderStatus(
  path: string,
  roots: readonly CodexRolloutRoot[],
  retried = false
): Promise<RolloutHeaderStatus> {
  const { header, path: resolvedPath } = await readHistoryBaseOrMoved(path, roots)
  if (header === 'vanished') {
    return { kind: 'vanished' }
  }
  if (header === 'failed') {
    return { kind: 'blocking' }
  }
  if (header === 'unreadable' || !header.settled) {
    const entry = await statUnlessAbsent(resolvedPath)
    if (!entry) {
      return entry === null && !retried
        ? readRolloutHeaderStatus(path, roots, true)
        : { kind: 'blocking' }
    }
    const ageMs = Date.now() - entry.mtimeMs
    if (ageMs >= UNFINISHED_HEADER_GRACE_MS) {
      return { kind: 'headerless' }
    }
    if (header === 'unreadable' || ageMs < UNFINISHED_HEADER_BLOCK_MS) {
      return { kind: 'blocking' }
    }
    return { kind: 'unfinished', statPath: resolvedPath, size: entry.size, mtimeMs: entry.mtimeMs }
  }
  return { kind: 'settled', base: header.base }
}
