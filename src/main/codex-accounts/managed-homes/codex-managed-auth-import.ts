import { unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { codexCredentialStore, readCodexHomeAuth } from '../credentials/codex-home-auth'
import { codexKeyringEntry, codexKeyringUser } from '../credentials/codex-linux-keyring'
import { readCodexAuthIdentity, type CodexAuthIdentity } from '../credentials/codex-auth-identity'
import { hasStoredCodexSubscription } from '../credentials/managed-codex-auth-readiness'
import { ManagedCodexHomeTemporarilyUnavailableError } from './host-codex-managed-home-ownership'
import type { CodexManagedHomePath } from './codex-managed-home-path'

export async function importCodexHomeAuth(
  paths: CodexManagedHomePath,
  sourceHome: string,
  managedHomePath: string,
  accountId: string
): Promise<{ identity: CodexAuthIdentity; file?: { path: string; contents: string } }> {
  const trimmed = sourceHome.trim()
  if (!trimmed) {
    throw new Error('A Codex home directory path is required.')
  }
  const resolvedSourceHome = resolve(trimmed)
  let auth: Awaited<ReturnType<typeof readCodexHomeAuth>>
  try {
    auth = await readCodexHomeAuth(resolvedSourceHome)
  } catch (error) {
    // An unreadable source cannot justify telling an authenticated user to log in again.
    if (error instanceof ManagedCodexHomeTemporarilyUnavailableError) {
      throw error
    }
    if (!isDefinitiveAbsence(error)) {
      throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, { cause: error })
    }
    throw new Error(
      `No Codex credentials found in ${resolvedSourceHome}. Run \`codex login\` into this directory first.`
    )
  }
  const trustedHome = await paths.assert(managedHomePath, accountId)
  const store = await codexCredentialStore(trustedHome)
  if (store === 'file' && auth.source === 'keyring') {
    throw new Error('Cannot import a keyring login into a file-backed Codex home.')
  }

  // Validate before replacing the old login. Do not depend on a second keyring read
  // after committing: the collection might lock, leaving the previous account label.
  const identity = readCodexAuthIdentity(auth.contents)
  if (!identity?.email || !hasStoredCodexSubscription(auth.contents)) {
    throw new Error('The new Codex login is not a complete subscription sign-in.')
  }
  // A pre-existing keyring login would shadow a new auto fallback file.
  if (
    store === 'file' ||
    (store === 'auto' &&
      auth.source === 'file' &&
      (await codexKeyringEntry(codexKeyringUser(trustedHome), 'read')) === null)
  ) {
    const path = join(await paths.assert(trustedHome, accountId), 'auth.json')
    return { identity, file: { path, contents: auth.contents } }
  }
  await codexKeyringEntry(codexKeyringUser(trustedHome), { write: auth.contents })
  if (store === 'auto') {
    // Match Codex's successful secure save. Do not leave the old account as a fallback.
    try {
      const home = await paths.assert(trustedHome, accountId)
      await unlink(join(home, 'auth.json'))
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        console.warn('[codex-accounts] Could not remove the previous Codex fallback file.')
      }
    }
  }
  return { identity }
}
