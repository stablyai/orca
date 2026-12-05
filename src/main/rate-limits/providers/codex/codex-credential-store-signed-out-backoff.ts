import { createHash } from 'node:crypto'

const FIRST_RETRY_MS = 5 * 60 * 1000
const MAX_RETRY_MS = 30 * 60 * 1000

/** A Codex home whose config lets Codex keep its sign-in in the OS credential store. */
export type CodexCredentialStoreHome = { home: string; configHash: string }

type SignedOutEntry = { configHash: string; retryAt: number; delayMs: number }

// Only a Codex process can see a keyring sign-in, so a signed-out answer is reused instead of
// starting Codex at each usage poll.
const signedOutByHome = new Map<string, SignedOutEntry>()
const clearGenerationByHome = new Map<string, number>()
let nextClearGeneration = 0
let allHomesClearGeneration = 0

export function codexCredentialStoreHome(home: string, config: string): CodexCredentialStoreHome {
  return { home, configHash: createHash('sha256').update(config).digest('hex') }
}

/** True while a recent signed-out answer for the same home and config still applies. */
export function isCodexCredentialStoreSignedOutBackedOff(
  store: CodexCredentialStoreHome,
  now = Date.now()
): boolean {
  const entry = signedOutByHome.get(store.home)
  return entry !== undefined && entry.configHash === store.configHash && now < entry.retryAt
}

export function getCodexCredentialStoreClearGeneration(home: string): number {
  return clearGenerationByHome.get(home) ?? allHomesClearGeneration
}

export function recordCodexCredentialStoreSignedOut(
  store: CodexCredentialStoreHome,
  clearGeneration: number,
  now = Date.now()
): void {
  if (getCodexCredentialStoreClearGeneration(store.home) !== clearGeneration) {
    return
  }
  const previous = signedOutByHome.get(store.home)
  const delayMs =
    previous?.configHash === store.configHash
      ? Math.min(previous.delayMs * 2, MAX_RETRY_MS)
      : FIRST_RETRY_MS
  signedOutByHome.set(store.home, { configHash: store.configHash, retryAt: now + delayMs, delayMs })
}

/** Lets the next usage read ask Codex again: a sign-in, an explicit refresh or an account change. */
export function clearCodexCredentialStoreSignedOut(home?: string): void {
  nextClearGeneration += 1
  if (home === undefined) {
    allHomesClearGeneration = nextClearGeneration
    clearGenerationByHome.clear()
    signedOutByHome.clear()
  } else {
    clearGenerationByHome.set(home, nextClearGeneration)
    signedOutByHome.delete(home)
  }
}
