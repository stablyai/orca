import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { readAgentStateFileSync } from '../../configuration/agent-state-file-reader'
import { resolveHostCodexManagedHomeVerdict } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { readMatchedNamedCodexLogin } from '../../../codex-accounts/credentials/managed-codex-auth-readiness'
import type { NamedCodexHomeGuard } from './codex-project-trust-worker-protocol'

// Recheck on the worker after its queue wait, before publishing into the account.
export function assertNamedCodexHome({
  account,
  managedAccountsRoot,
  systemHome,
  ownershipOnly
}: NamedCodexHomeGuard): void {
  const candidatePath = account.managedHomePath
  const file = join(candidatePath, 'auth.json')
  if (
    getSystemCodexHomePath() !== systemHome ||
    resolveHostCodexManagedHomeVerdict({
      candidatePath,
      managedAccountsRoot,
      systemCodexHomePath: systemHome,
      expectedAccountId: account.id
    }).kind !== 'owned' ||
    (!ownershipOnly &&
      (!lstatSync(file).isFile() ||
        !readMatchedNamedCodexLogin(readAgentStateFileSync(file), account)))
  ) {
    throw new Error('The requested Codex sign-in changed')
  }
}
