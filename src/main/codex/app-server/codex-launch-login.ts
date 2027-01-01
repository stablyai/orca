import { createHash } from 'node:crypto'
import { readCodexAuthIdentity } from '../../codex-accounts/credentials/codex-auth-identity'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../../provider-process/provider-process-launch'
import { getSystemCodexHomePath } from '../configuration/homes/codex-home-paths'
import {
  codexUsesHostCredentials,
  readCodexHomeFile
} from '../structured/launch/codex-configured-launch-defaults'

export function codexLaunchHome(
  launch: Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>
): string {
  const home = launch.envToDelete?.includes('CODEX_HOME') ? undefined : launch.env?.CODEX_HOME
  return home || getSystemCodexHomePath()
}

/** Codex compares only this id before it reloads a changed login; null when it can't be read. */
export async function readCodexLoginKey(home: string): Promise<string | null> {
  const contents = await readCodexHomeFile(home, 'auth.json').catch(() => '')
  const accountId = readCodexAuthIdentity(contents)?.providerAccountId
  return accountId ? createHash('sha256').update(accountId).digest('hex').slice(0, 16) : null
}

/** The login an app-server starts on; null when its sign-in isn't the one in auth.json. */
export async function readCodexLaunchLoginKey(
  launch: Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>
): Promise<string | null> {
  const home = codexLaunchHome(launch)
  const hosted = await codexUsesHostCredentials(home, resolveProviderChildEnv(launch, process.env))
  return hosted ? readCodexLoginKey(home) : null
}
