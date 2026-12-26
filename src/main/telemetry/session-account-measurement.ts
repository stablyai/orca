import { isPlainRecord } from '../../shared/validation/plain-record'
import { sessionStartStore } from './client'

export type Measurement = { actual?: string | null; reason?: 'old_cli' | 'account_unreported' }

export function measureCodexAccount(reply: unknown): Measurement {
  if (!isPlainRecord(reply) || !isPlainRecord(reply.account)) {
    return {}
  }
  const { accountId } = reply.account
  if (typeof accountId !== 'string' || !accountId) {
    return {}
  }
  const rows = sessionStartStore()
    ?.getSettings()
    .codexManagedAccounts?.filter((row) => row.providerAccountId === accountId)
  return { actual: rows?.length === 1 ? rows[0].id : undefined }
}
