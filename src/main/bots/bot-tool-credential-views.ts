// A sealed tool credential entry, opened, as callers read it: headers or a source, or Orca's sign-in.
import type { Entry } from './bot-tool-credential-envelope'
import type { BotToolCredential, BotToolOAuthEntry } from './bot-tool-credentials'
import { BotToolOAuthRecordSchema } from './tool-oauth/bot-tool-oauth-record'

export function credentialOf(entry: Entry | null): BotToolCredential | null {
  if (!entry || entry.kind === 'oauth') {
    return null
  }
  return {
    url: entry.url,
    ...(entry.kind === 'source' ? { source: entry.source } : {}),
    headers: { ...entry.headers }
  }
}

export function oauthOf(entry: Entry | null): BotToolOAuthEntry | null {
  if (entry?.kind !== 'oauth') {
    return null
  }
  const record = BotToolOAuthRecordSchema.safeParse(entry.record)
  return {
    url: entry.url,
    grant: entry.grant,
    revision: entry.revision,
    record: record.success ? record.data : { resource: entry.url }
  }
}
