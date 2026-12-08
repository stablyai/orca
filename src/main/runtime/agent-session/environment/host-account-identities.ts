import { createHash } from 'node:crypto'
import type {
  HostAccountIdentities,
  HostAccountIdentity
} from '../../../../shared/agent-accounts/host-account-identities'
import type { AccountsSnapshot } from './runtime-account-controller'

function email(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase()
  return trimmed ? trimmed : null
}

function identity(
  agent: HostAccountIdentity['agent'],
  address: string,
  source: HostAccountIdentity['source'],
  selected: boolean
): HostAccountIdentity {
  const key = createHash('sha256').update(`orca-host-login\n${agent}\n${address}`).digest('hex')
  return { agent, key, source, selected }
}

/**
 * The logins this host's agents run on, as keys only: no email, id, token or path leaves it.
 * `systemClaudeEmail` reads the plain `claude login`'s address, which the accounts snapshot leaves
 * out on a host with no Orca-managed accounts (the commonest host).
 */
export function hostAccountIdentities(
  snapshot: Pick<AccountsSnapshot, 'claude' | 'codex'>,
  systemClaudeEmail: () => string | null | undefined = () => null
): HostAccountIdentities {
  const identities: HostAccountIdentity[] = []
  const claudeSelected = snapshot.claude.activeAccountIdsByRuntime
    ? snapshot.claude.activeAccountIdsByRuntime.host
    : snapshot.claude.activeAccountId
  for (const account of snapshot.claude.accounts) {
    const address = email(account.email)
    if (address) {
      identities.push(identity('claude', address, 'managed', account.id === claudeSelected))
    }
  }
  const claudeSystem = email(snapshot.claude.systemDefaultEmail ?? systemClaudeEmail())
  if (claudeSystem) {
    identities.push(identity('claude', claudeSystem, 'system', claudeSelected === null))
  }
  const codexSelected = snapshot.codex.activeAccountIdsByRuntime
    ? snapshot.codex.activeAccountIdsByRuntime.host
    : snapshot.codex.activeAccountId
  for (const account of snapshot.codex.accounts) {
    const address = email(account.email)
    if (address) {
      identities.push(identity('codex', address, 'managed', account.id === codexSelected))
    }
  }
  const codexSystem = snapshot.codex.systemDefault
  const codexSystemEmail = codexSystem?.authKind === 'oauth' ? email(codexSystem.email) : null
  if (codexSystemEmail) {
    identities.push(identity('codex', codexSystemEmail, 'system', codexSelected === null))
  }
  return { identities }
}
