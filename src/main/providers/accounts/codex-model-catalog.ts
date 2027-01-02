import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import { normalizeRuntimePathForComparison as norm } from '#shared/file-access/cross-platform-path'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { isRecord } from '#shared/validation/record'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import type { RecoveryHistorySubject } from './account-recovery-history'
import { automaticHostPick } from './host-account-mutation-queue'
import type { resolveNextHostAccount } from './next-account-resolution'
import type { AccountSwitchSettings } from './automatic-switch-reason'

const CODEX_MODEL_LIST_FRESH_MS = 24 * 60 * 60_000
type Catalog = NonNullable<ReturnType<typeof parseCatalog>>
export type CodexModelCache = Map<string, Promise<Catalog | null>>
const EMPTY: ReadonlySet<string> = new Set()
const text = (v: unknown) => (typeof v === 'string' ? v.trim() || undefined : undefined)

function parseCatalog(raw: string) {
  const o: unknown = parseJsonWithoutByteOrderMark(raw)
  if (!isRecord(o) || !Array.isArray(o.models)) {
    return null
  }
  const fetchedAt = Date.parse(text(o.fetched_at) ?? '')
  const slugs = new Set(
    o.models
      .map((m) => (isRecord(m) ? text(m.slug) : undefined))
      .filter((s): s is string => Boolean(s))
  )
  // Codex empties models_cache.json when a login is rejected.
  return Number.isFinite(fetchedAt) && slugs.size
    ? { fetchedAt, clientVersion: text(o.client_version), slugs }
    : null
}

async function readCatalog(home: string, cache: CodexModelCache, now: number) {
  const key = norm(home)
  let pending = cache.get(key)
  if (!pending) {
    pending = readFile(join(home, 'models_cache.json'), 'utf8')
      .then(parseCatalog)
      .catch(() => null)
    cache.set(key, pending)
  }
  const list = await pending
  return list && list.fetchedAt <= now ? list : null
}

async function missingModels(
  home: string,
  signedInAt: number,
  models: readonly string[],
  currentHome: string | undefined,
  accounts: readonly CodexManagedAccount[],
  now: number,
  cache: CodexModelCache
) {
  const list = await readCatalog(home, cache, now)
  if (!list || list.fetchedAt <= signedInAt) {
    return
  }
  const absent = models.filter((model) => !list.slugs.has(model))
  if (!absent.length) {
    return
  }
  const current = currentHome ? await readCatalog(currentHome, cache, now) : null
  const known = new Set(current?.slugs)
  for (const account of accounts) {
    if (
      norm(account.managedHomePath) !== norm(home) &&
      switchDestinationBlock(account, EMPTY) !== 'other-runtime'
    ) {
      const other = await readCatalog(account.managedHomePath, cache, now)
      other?.slugs.forEach((model) => known.add(model))
    }
  }
  return {
    models: new Set(absent.filter((model) => known.has(model))),
    fresh:
      now - list.fetchedAt <= CODEX_MODEL_LIST_FRESH_MS &&
      Boolean(current?.clientVersion && list.clientVersion === current.clientVersion)
  }
}

const subjectModel = (subject: RecoveryHistorySubject) =>
  text(subject.record?.options?.model ?? ('model' in subject ? subject.model : undefined))

export function codexModelRanking(input: Parameters<typeof resolveNextHostAccount>[0]) {
  const { provider, affectedChats, activeAccount, settings, now, codexModelCache } = input
  if (provider !== 'codex') {
    return
  }
  const models = [
    ...new Set(affectedChats.map(subjectModel).filter((model) => model !== undefined))
  ]
  if (!models.length) {
    return
  }
  const trigger = subjectModel(affectedChats[0])
  const cache = codexModelCache ?? new Map()
  const accounts = settings.codexManagedAccounts ?? []
  return async (home: string, signedInAt: number, usage: 'room' | 'unknown') => {
    const missing = await missingModels(
      home,
      signedInAt,
      models,
      activeAccount.home,
      accounts,
      now,
      cache
    )
    const unknown = Number(usage === 'unknown')
    if (!missing?.models.size) {
      return unknown
    }
    if (trigger && missing.models.has(trigger)) {
      return missing.fresh ? -1 : 4
    }
    return 2 + unknown
  }
}

export async function codexSelectedAccountLacksModel(
  settings: Partial<AccountSwitchSettings>,
  id: string | null,
  rawModel: string | undefined,
  src: { home?: string; accountId?: string | null },
  now: number,
  cache?: CodexModelCache
): Promise<boolean> {
  const model = text(rawModel)
  const accounts = settings.codexManagedAccounts ?? []
  const selected = accounts.find((account) => account.id === id)
  if (
    !model ||
    !selected ||
    !isAutomaticSwitchingOn(settings, 'codex') ||
    automaticHostPick('codex', settings) !== id
  ) {
    return false
  }
  const byId =
    src.accountId === null
      ? getSystemCodexHomePath()
      : accounts.find((a) => a.id === src.accountId)?.managedHomePath
  const missing = await missingModels(
    selected.managedHomePath,
    selected.lastAuthenticatedAt,
    [model],
    src.home ?? byId,
    accounts,
    now,
    cache ?? new Map()
  )
  return Boolean(missing?.fresh && missing.models.has(model))
}
