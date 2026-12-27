import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  codexUsesHostCredentials,
  readCodexHomeFile
} from '../../codex/structured/launch/codex-configured-launch-defaults'
import {
  hasStoredCodexSubscription,
  readMatchedNamedCodexLogin
} from './managed-codex-auth-readiness'

/** Whether a running Codex's folder still holds the login of that account slot, from this disk alone. */
export async function holdsCodexSlotLogin(
  settings: Pick<GlobalSettings, 'codexManagedAccounts'>,
  {
    accountId,
    home,
    startedAt,
    env
  }: {
    /** Null for System default. */
    accountId: string | null
    home: string
    /** Undefined when unknown; a Codex from before the last sign-in may speak for another login. */
    startedAt: number | undefined
    env: NodeJS.ProcessEnv
  }
): Promise<boolean> {
  const saved = settings.codexManagedAccounts.find((account) => account.id === accountId)
  if (
    accountId !== null &&
    (!saved ||
      saved.signedOutAt !== undefined ||
      startedAt === undefined ||
      startedAt < saved.lastAuthenticatedAt)
  ) {
    return false
  }
  if (!(await codexUsesHostCredentials(home, env))) {
    return false
  }
  const login = await readCodexHomeFile(home, 'auth.json')
  return saved
    ? readMatchedNamedCodexLogin(login, saved) !== null
    : hasStoredCodexSubscription(login)
}
