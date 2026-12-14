// The owner's private-endpoint opt-in lives on the tool; an Orca sign-in keeps a copy for token
// exchange, refresh and revocation, and this keeps that copy in step when the tool is written.
import { commitBotToolOAuth, type BotToolCredentialsReader } from '../bot-tool-credentials'
import { withPrivateAuthTrust } from './bot-tool-oauth-record'

/** `reader` reuses one read of the credential store for many servers. */
export function syncPrivateAuthTrust(
  folder: string,
  row: { credential?: unknown; allowPrivateAuthServer?: unknown },
  reader: BotToolCredentialsReader
): void {
  if (typeof row.credential !== 'string') {
    return
  }
  const trusted = row.allowPrivateAuthServer === true
  const stored = reader.oauth(row.credential)
  if (!stored || (stored.record.allowPrivateAuthServer === true) === trusted) {
    return
  }
  commitBotToolOAuth(
    folder,
    row.credential,
    (current) =>
      current ? { ...current, record: withPrivateAuthTrust(current.record, trusted) } : undefined,
    { statusOnly: true }
  )
}
