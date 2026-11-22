// Whether this member's Claude login is linked for Orca Cloud, the login a cloud bot runs on when
// they hold it (DESIGN 6.5.1). The server checks it again (setup step `agent_login`).
import { useOrcaCloudAgentAccounts } from '@/lib/orca-cloud/orca-cloud-agent-accounts-store'
import {
  isUsableAgentCredential,
  orcaCloudProviderState
} from '../../../../shared/orca-cloud-agents/orca-cloud-agents-wire'

/**
 * - `linked`: usable now.
 * - `not_linked`: never linked, or revoked.
 * - `expired`: linked once; signing in again fixes it.
 * - `provider_off`: Orca Cloud can't use Claude logins right now.
 * - `unknown`: couldn't read it; the setup check reports.
 */
export type CloudBotLoginLink =
  | 'loading'
  | 'linked'
  | 'not_linked'
  | 'expired'
  | 'provider_off'
  | 'unknown'

export function useCloudBotClaudeLoginLink(enabled: boolean): CloudBotLoginLink {
  const accounts = useOrcaCloudAgentAccounts(enabled)
  const { load } = accounts
  if (load.kind === 'loading') {
    return 'loading'
  }
  if (load.kind !== 'ready') {
    return 'unknown'
  }
  const { credentials } = load.status
  if (orcaCloudProviderState(credentials, 'claude') !== 'on') {
    return 'provider_off'
  }
  const state = credentials.claude.state
  if (isUsableAgentCredential(state)) {
    return 'linked'
  }
  return state === 'expired' ? 'expired' : 'not_linked'
}
