import { lstat, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveKiroHomeDir } from '#shared/agent-launch/environment/kiro-home'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { arrayValue, asRecord, firstString } from '../../ai-vault/parsing/session-record-fields'
import {
  kiroV3ManifestCwd,
  kiroV3SessionDirectoryPredicate
} from '../../ai-vault/scanners/kiro/kiro-v3-layout'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import { visitJsonlLinesFromOffset } from '../source-input/jsonl/jsonl-line-offsets'
import { attributeUsageEvent } from '../worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../worktree-attribution/usage-worktree-resolver'
import type { KiroUsageDay, KiroUsageFile } from './types'

type Turn = KiroUsageFile['turns'][number]

function credits(payload: Record<string, unknown>): number | null {
  let total: number | null = null
  for (const value of arrayValue(payload.promptTurnSummaries)) {
    const entry = asRecord(value)
    const usage = entry?.usage
    if (
      entry?.unit === 'credit' &&
      typeof usage === 'number' &&
      Number.isFinite(usage) &&
      usage >= 0
    ) {
      total = (total ?? 0) + usage
    }
  }
  return total
}

async function readSession(dir: string, previous?: KiroUsageFile): Promise<KiroUsageFile | null> {
  const path = join(dir, 'messages.jsonl')
  const manifestPath = join(dir, 'session.json')
  const [log, meta] = await Promise.all([lstat(path), lstat(manifestPath)])
  if (!log.isFile() || !meta.isFile()) {
    return null
  }
  const fingerprint = [log.mtimeMs, log.size, meta.mtimeMs, meta.size].join('/')
  if (previous?.fingerprint === fingerprint && Array.isArray(previous.turns)) {
    return previous
  }
  const manifest = parseJsonObject(await readFile(manifestPath, 'utf8'))
  if (!manifest) {
    return null
  }
  const cwd = kiroV3ManifestCwd(manifest) ?? extractString(manifest.cwd)
  const defaultModel = firstString(manifest, ['modelId', 'model']) ?? 'Unknown'
  const turns = new Map<string, Turn>()
  const models = new Map<string, string>()
  await visitJsonlLinesFromOffset(path, 0, (line, offset) => {
    if (
      !line.includes('usage_summary') &&
      !line.includes('turn_start') &&
      !line.includes('reasoningModelId')
    ) {
      return
    }
    const record = parseJsonObject(line)
    const payload = asRecord(record?.payload)
    const timestamp = extractString(record?.timestamp)
    if (!payload || !timestamp || !Number.isFinite(Date.parse(timestamp))) {
      return
    }
    const id = firstString(payload, ['turnId', 'executionId'])
    if (payload.type === 'assistant' && id) {
      const model = extractString(payload.reasoningModelId)
      if (model) {
        const normalized = model.replace(/^qdev::/, '')
        models.set(id, normalized)
        const existing = turns.get(id)
        if (existing && existing.model !== normalized) {
          turns.set(id, { ...existing, model: normalized })
        }
      }
      return
    }
    if (payload.type !== 'usage_summary' && (payload.type !== 'turn_start' || !id)) {
      return
    }
    const key = id ?? extractString(record?.id) ?? String(offset)
    const model = firstString(payload, ['modelId', 'model']) ?? models.get(key) ?? defaultModel
    const prior = turns.get(key)
    const amount = credits(payload)
    if (prior && amount === null) {
      if (prior.model !== model) {
        turns.set(key, { ...prior, model })
      }
      return
    }
    turns.set(key, { key, timestamp, model, credits: amount })
  })
  return { path, fingerprint, cwd, turns: [...turns.values()] }
}

async function directories(root: string, depth: number) {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries.filter(
      (entry) => entry.isDirectory() && kiroV3SessionDirectoryPredicate(entry.name, depth)
    )
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}

export async function scanKiroUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previous: KiroUsageFile[],
  onFilesScanned?: (count: number) => void,
  roots = [join(resolveKiroHomeDir(), 'sessions'), join(homedir(), '.kiro', 'sessions')]
) {
  const resolve = await createUsageWorktreeResolver(worktrees)
  const files = new Map(previous.map((file) => [file.path, file]))
  const processedFiles: KiroUsageFile[] = []
  const daily = new Map<string, KiroUsageDay>()
  const latest = new Map<string, string>()
  const seen = new Set<string>()
  function consume(sessionId: string, file: KiroUsageFile) {
    processedFiles.push(file)
    for (const turn of file.turns) {
      const identity = JSON.stringify([sessionId, turn.key])
      if (seen.has(identity)) {
        continue
      }
      const event = attributeUsageEvent({ timestamp: turn.timestamp, cwd: file.cwd }, resolve)
      if (!event) {
        continue
      }
      seen.add(identity)
      const last = latest.get(sessionId)
      if (!last || Date.parse(last) < Date.parse(turn.timestamp)) {
        latest.set(sessionId, turn.timestamp)
      }
      const { day, projectKey, projectLabel, worktreeId } = event
      const key = JSON.stringify([sessionId, day, turn.model, projectKey])
      const row = daily.get(key) ?? {
        sessionId,
        day,
        model: turn.model,
        projectKey,
        projectLabel,
        inOrca: worktreeId !== null,
        credits: null
      }
      if (turn.credits !== null) {
        row.credits = (row.credits ?? 0) + turn.credits
      }
      daily.set(key, row)
    }
  }
  for (const root of new Set(roots)) {
    for (const workspace of await directories(root, 0)) {
      const folder = join(root, workspace.name)
      for (const session of await directories(folder, 1)) {
        const dir = join(folder, session.name)
        try {
          const file = await readSession(dir, files.get(join(dir, 'messages.jsonl')))
          if (file) {
            consume(session.name, file)
          }
        } catch (error) {
          if (!isDefinitiveAbsence(error)) {
            throw error
          }
        }
        onFilesScanned?.(1)
      }
    }
  }
  return {
    processedFiles,
    sessions: [...latest].map(([sessionId, lastActiveAt]) => ({ sessionId, lastActiveAt })),
    dailyAggregates: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day))
  }
}
