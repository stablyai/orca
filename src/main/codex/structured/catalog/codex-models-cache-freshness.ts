import { stat } from 'node:fs/promises'
import { join } from 'node:path'

// Codex's FileModelsCache TTL (5m); an unchanged older models_cache.json indicates bundled fallback.
const CODEX_MODELS_CACHE_TTL_MS = 5 * 60_000

export type CodexModelsCacheStat = { mtimeMs: number; size: number; ino: number }
export type CodexAccountReadKind =
  | 'chatgpt'
  | 'apiKey'
  | 'custom'
  | 'notSignedIn'
  | 'rpcError'
  | 'unknown'

export async function readCodexModelsCacheStat(
  homePath: string
): Promise<CodexModelsCacheStat | null> {
  try {
    const info = await stat(join(homePath, 'models_cache.json'))
    return { mtimeMs: info.mtimeMs, size: info.size, ino: info.ino }
  } catch {
    return null
  }
}

export function classifyCodexAccountRead(response: unknown): CodexAccountReadKind {
  if (
    typeof response !== 'object' ||
    response === null ||
    Array.isArray(response) ||
    !('account' in response)
  ) {
    return 'unknown'
  }
  const requiresOpenaiAuth =
    'requiresOpenaiAuth' in response ? response.requiresOpenaiAuth : undefined
  if (requiresOpenaiAuth === false) {
    return 'custom'
  }
  const { account } = response
  if (account === null) {
    return requiresOpenaiAuth === true ? 'notSignedIn' : 'unknown'
  }
  if (typeof account === 'object' && !Array.isArray(account)) {
    const type = 'type' in account ? account.type : undefined
    if (type === 'apiKey') {
      return 'apiKey'
    }
    if (type === 'chatgpt') {
      return 'chatgpt'
    }
  }
  return 'unknown'
}

export function isCodexOfflineBundledFallback(input: {
  accountRead: CodexAccountReadKind
  usesLocalModelCatalog: boolean
  cacheBefore: CodexModelsCacheStat | null
  cacheAfter: CodexModelsCacheStat | null
  now: number
}): boolean {
  if (
    input.usesLocalModelCatalog ||
    input.accountRead === 'apiKey' ||
    input.accountRead === 'custom' ||
    input.accountRead === 'notSignedIn' ||
    (input.accountRead === 'unknown' && input.cacheBefore === null)
  ) {
    return false
  }
  const { cacheBefore, cacheAfter } = input
  if (cacheAfter === null) {
    return true
  }
  const cacheUpdated =
    cacheBefore === null ||
    cacheAfter.mtimeMs !== cacheBefore.mtimeMs ||
    cacheAfter.size !== cacheBefore.size ||
    cacheAfter.ino !== cacheBefore.ino
  return !cacheUpdated && input.now - cacheAfter.mtimeMs > CODEX_MODELS_CACHE_TTL_MS
}
