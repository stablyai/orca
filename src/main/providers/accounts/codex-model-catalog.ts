import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isRecord } from '#shared/validation/record'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import type { RecoveryHistorySubject } from './account-recovery-history'
import type { resolveNextHostAccount } from './next-account-resolution'

const FRESH_MS = 24 * 60 * 60_000
const EMPTY: ReadonlySet<string> = new Set()
const modelName = (value: unknown) =>
  typeof value === 'string' ? value.trim().toLowerCase() || undefined : undefined

function parseCatalog(raw: string) {
  const data: unknown = parseJsonWithoutByteOrderMark(raw)
  if (!isRecord(data) || !Array.isArray(data.models) || typeof data.fetched_at !== 'string') {
    return null
  }
  const fetchedAt = Date.parse(data.fetched_at)
  const slugs = new Set<string>()
  for (const entry of data.models) {
    const slug = isRecord(entry) && modelName(entry.slug)
    if (!slug) {
      return null
    }
    slugs.add(slug)
  }
  return Number.isFinite(fetchedAt) && slugs.size
    ? { fetchedAt, version: data.client_version, slugs }
    : null
}

const subjectModel = (subject: RecoveryHistorySubject) =>
  modelName(('model' in subject ? subject.model : undefined) ?? subject.record?.options?.model)

export type CodexModelRank = (id: string, usage: 'room' | 'unknown') => Promise<number>

export function codexModelRanking({
  provider,
  affectedChats,
  activeAccount,
  settings,
  now
}: Pick<
  Parameters<typeof resolveNextHostAccount>[0],
  'provider' | 'affectedChats' | 'activeAccount' | 'settings' | 'now'
>): CodexModelRank | undefined {
  if (provider !== 'codex') {
    return
  }
  const models = new Set(affectedChats.map(subjectModel).filter((model) => model !== undefined))
  if (!models.size) {
    return
  }
  const trigger = subjectModel(affectedChats[0])
  const load = async () => {
    const reads = new Map<string, Promise<ReturnType<typeof parseCatalog>>>()
    const catalogs = new Map<string, NonNullable<ReturnType<typeof parseCatalog>>>()
    const known = new Set<string>()
    for (const account of settings.codexManagedAccounts ?? []) {
      if (switchDestinationBlock(account, EMPTY) === 'other-runtime') {
        continue
      }
      const key = normalizeRuntimePathForComparison(account.managedHomePath)
      let read = reads.get(key)
      if (!read) {
        read = readFile(join(account.managedHomePath, 'models_cache.json'), 'utf8')
          .then(parseCatalog)
          .catch(() => null)
        reads.set(key, read)
      }
      const list = await read
      if (list && list.fetchedAt <= now && list.fetchedAt > account.lastAuthenticatedAt) {
        catalogs.set(account.id, list)
        list.slugs.forEach((slug) => known.add(slug))
      }
    }
    return { catalogs, known }
  }

  let index: ReturnType<typeof load> | undefined
  return async (id, usage) => {
    const { catalogs, known } = await (index ??= load())
    const list = catalogs.get(id)
    const unknown = Number(usage === 'unknown')
    if (!list) {
      return unknown
    }
    if (trigger && known.has(trigger) && !list.slugs.has(trigger)) {
      // A system login lacks a sign-in timestamp, so it cannot confirm the catalog version.
      const sourceVersion =
        activeAccount.id === null ? undefined : catalogs.get(activeAccount.id)?.version
      return now - list.fetchedAt <= FRESH_MS &&
        typeof sourceVersion === 'string' &&
        sourceVersion &&
        list.version === sourceVersion
        ? -1
        : 4 + unknown
    }
    for (const model of models) {
      if (known.has(model) && !list.slugs.has(model)) {
        return 2 + unknown
      }
    }
    return unknown
  }
}
