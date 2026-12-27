import { refreshGoogleAccount, type GoogleTokenDeps } from './google-account-tokens'
import {
  listGoogleAccounts,
  saveGoogleReadiness,
  type GoogleAccountEntry,
  type GoogleAccountRecord
} from './google-credential-store'
import { checkGoogleService } from './google-readiness'

function needsGmailReadiness(record: GoogleAccountRecord): boolean {
  return (
    record.status === 'connected' &&
    !!record.choices?.includes('gmail-readonly') &&
    !record.services.some((service) => service.service === 'gmail')
  )
}

export function googleReadinessRecovery(deps: GoogleTokenDeps) {
  const pending = new Map<string, Promise<void>>()
  async function recover(email: string): Promise<void> {
    try {
      const record = await refreshGoogleAccount(email, deps)
      if (!record.refreshToken || !record.accessToken || !needsGmailReadiness(record)) {
        return
      }
      const gmail = await checkGoogleService('gmail', {
        http: deps.http,
        accessToken: record.accessToken,
        grantedScopes: record.grantedScopes,
        choices: ['gmail-readonly'],
        ...(record.projectId ? { projectId: record.projectId } : {})
      })
      if (gmail.state !== 'error') {
        await saveGoogleReadiness(record, [...record.services, gmail])
      }
    } catch {
      // An ordinary status read remains available when the recovery check cannot run.
    }
  }
  return async (listed: GoogleAccountEntry[], only?: (email: string) => boolean) => {
    const eligible = listed.filter(
      (entry) =>
        'record' in entry && (!only || only(entry.email)) && needsGmailReadiness(entry.record)
    )
    if (!eligible.length) {
      return listed
    }
    await Promise.all(
      eligible.map(async (entry) => {
        const key = entry.email.toLowerCase()
        let repair = pending.get(key)
        if (!repair) {
          repair = recover(entry.email).finally(() => pending.delete(key))
          pending.set(key, repair)
        }
        await repair
      })
    )
    return listGoogleAccounts()
  }
}
