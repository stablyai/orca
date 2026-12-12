import {
  isAiVaultSessionRecoverableEmpty,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { dedupeScannedSessions, sessionAliasKey } from '../parsing/session-root-dedup'
import { codexSessionRootRank } from '../scanners/codex/codex-session-root-dedup'

/** The fields the scan changed after the cache row (host, enrichment), including removed ones. */
export function shallowPatch(
  cached: AiVaultSession,
  session: AiVaultSession
): Record<string, unknown> | undefined {
  const before = new Map<string, unknown>(Object.entries(cached))
  const changed: [string, unknown][] = Object.entries(session).filter(
    ([key, value]) => before.get(key) !== value
  )
  const after = new Set(Object.keys(session))
  for (const key of before.keys()) {
    if (!after.has(key)) {
      changed.push([key, undefined])
    }
  }
  return changed.length > 0 ? Object.fromEntries(changed) : undefined
}

// Groups only need to bring alias rows together; a rare collision just dedupes a few unrelated rows by their real keys.
export function hashGroup(value: string): number {
  let low = 0x811c9dc5
  let high = 0x01000193
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    low = Math.imul(low ^ code, 0x01000193)
    high = Math.imul(high ^ code, 0x5bd1e995)
  }
  // Small-integer range keeps the record free of a boxed number.
  return (high ^ (low >>> 7)) & 0x3fffffff
}

/** Records an alias group loses: duplicate ids, then the existing alias choice. */
export function losingMembers(members: readonly [number, AiVaultSession | null][]): number[] {
  const byId = new Map<string, number>()
  const losers: number[] = []
  for (const [index, session] of members) {
    if (!session) {
      continue
    }
    const previous = byId.get(session.id)
    if (previous !== undefined) {
      losers.push(previous)
    }
    byId.set(session.id, index)
  }
  const sessions = new Map<AiVaultSession, number>()
  for (const [index, session] of members) {
    if (session && byId.get(session.id) === index) {
      sessions.set(session, index)
    }
  }
  // A batch parsed each Codex copy alone; pick among copies of one rollout as its single candidate would.
  const codexCopies = new Map<string, AiVaultSession[]>()
  const contenders: AiVaultSession[] = []
  for (const session of sessions.keys()) {
    const alias = session.agent === 'codex' ? sessionAliasKey(session) : null
    const copies = alias ? codexCopies.get(alias) : undefined
    if (copies) {
      copies.push(session)
    } else if (alias) {
      codexCopies.set(alias, [session])
    } else {
      contenders.push(session)
    }
  }
  for (const copies of codexCopies.values()) {
    copies.sort(
      (a, b) =>
        codexSessionRootRank(a.codexHome) - codexSessionRootRank(b.codexHome) ||
        Number(a.filePath.endsWith('.zst')) - Number(b.filePath.endsWith('.zst')) ||
        (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0)
    )
    contenders.push(copies.find(isReadable) ?? copies[0])
  }
  const kept = new Set(dedupeScannedSessions(contenders))
  for (const [session, index] of sessions) {
    if (!kept.has(session)) {
      losers.push(index)
    }
  }
  return losers
}

function isReadable(session: AiVaultSession): boolean {
  return isAiVaultSessionResumableContent(session) || isAiVaultSessionRecoverableEmpty(session)
}
