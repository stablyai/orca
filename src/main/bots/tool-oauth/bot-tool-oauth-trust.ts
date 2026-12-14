// The owner's private-endpoint opt-in lives on the tool; an Orca sign-in keeps a copy for token
// exchange, refresh and revocation, and this keeps that copy in step when the tool is written.
import {
  botToolCredentialsReader,
  commitBotToolOAuth,
  type BotToolCredentialsReader
} from '../bot-tool-credentials'
import { botToolTrustRowsOf } from '../bot-tools-path'
import { withPrivateAuthTrust } from './bot-tool-oauth-record'

const SYNC_ATTEMPTS = 3

/**
 * `reader` reuses one read of the credential store for many servers. Answers false only when the
 * copy still disagrees after fresh re-reads (another Orca kept changing the store), so the caller
 * can refuse the save instead of reporting success with the stale trust in force.
 */
export function syncPrivateAuthTrust(
  folder: string,
  row: { credential?: unknown; allowPrivateAuthServer?: unknown },
  reader: BotToolCredentialsReader
): boolean {
  if (typeof row.credential !== 'string') {
    return true
  }
  const credentialId = row.credential
  const trusted = row.allowPrivateAuthServer === true
  let currentReader = reader
  for (let attempt = 0; attempt < SYNC_ATTEMPTS; attempt += 1) {
    const stored = currentReader.oauth(credentialId)
    if (!stored || (stored.record.allowPrivateAuthServer === true) === trusted) {
      return true
    }
    const committed = commitBotToolOAuth(
      folder,
      credentialId,
      (current) =>
        current ? { ...current, record: withPrivateAuthTrust(current.record, trusted) } : undefined,
      { statusOnly: true }
    )
    if (committed !== undefined) {
      return true
    }
    // Publication lost a race with another Orca: read the store afresh and try again.
    currentReader = botToolCredentialsReader(folder)
  }
  return false
}

/**
 * Every row's copy in step, refusing the save while any still disagrees after its retries. Rows
 * are re-read from the tools file as it stands now when it can be read: another Orca sharing this
 * folder may have saved since `rows` were read, and its completed save wins over this one's.
 */
export function syncPrivateAuthTrustsOrThrow(
  folder: string,
  rows: readonly { credential?: unknown; allowPrivateAuthServer?: unknown }[],
  reader: BotToolCredentialsReader
): void {
  const currentRows = botToolTrustRowsOf(folder) ?? rows
  const synced = currentRows.map((row) => syncPrivateAuthTrust(folder, row, reader))
  if (!synced.every(Boolean)) {
    throw new Error('The bot’s tool credentials changed in another Orca. Try again.')
  }
}

/** Every row's copy in step; false when any still disagrees after its retries. */
export function syncPrivateAuthTrusts(
  folder: string,
  rows: readonly { credential?: unknown; allowPrivateAuthServer?: unknown }[],
  reader: BotToolCredentialsReader
): boolean {
  return rows.map((row) => syncPrivateAuthTrust(folder, row, reader)).every(Boolean)
}
