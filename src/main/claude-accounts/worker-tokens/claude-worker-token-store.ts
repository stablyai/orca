import { createEncryptedApiKeyFileStore } from '../../credentials/encrypted-api-key-file-store'

/**
 * Long-lived Claude setup tokens (`claude setup-token`), one per saved account, that this
 * coordinator hands to the workers it starts on other computers. A setup token never refreshes,
 * so a worker using it cannot invalidate the refreshable login this computer keeps for itself.
 * Sealed together in one encrypted file; never logged, never sent except in a worker's grant.
 */
const store = createEncryptedApiKeyFileStore({
  fileName: 'claude-worker-tokens.enc',
  envelopePrefix: 'orca-claude-worker-tokens:v1:',
  providerLabel: 'Claude worker login',
  logScope: 'claude-worker-tokens'
})

type TokensByAccount = Record<string, string>

async function readAll(): Promise<TokensByAccount> {
  const raw = await store.read()
  if (!raw) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
  } catch {
    return {}
  }
}

export async function readClaudeWorkerToken(accountId: string): Promise<string | null> {
  return (await readAll())[accountId] ?? null
}

export async function hasClaudeWorkerToken(accountId: string): Promise<boolean> {
  return (await readClaudeWorkerToken(accountId)) !== null
}

export async function saveClaudeWorkerToken(accountId: string, token: string): Promise<void> {
  const trimmed = token.trim()
  if (!/^\S{20,4096}$/.test(trimmed)) {
    throw new Error(
      'That is not a Claude setup token. Run `claude setup-token` and paste its output.'
    )
  }
  await store.save(JSON.stringify({ ...(await readAll()), [accountId]: trimmed }))
}

export async function clearClaudeWorkerToken(accountId: string): Promise<void> {
  const { [accountId]: _removed, ...rest } = await readAll()
  await (Object.keys(rest).length === 0 ? store.clear() : store.save(JSON.stringify(rest)))
}
