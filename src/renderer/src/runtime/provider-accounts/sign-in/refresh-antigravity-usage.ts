import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { ProviderAccountsSnapshot } from '../observations/runtime-provider-accounts-client'
import { appStoreActions } from '@/store/actions'

/** Re-reads the host's live Antigravity quota, including the unsaved current agy login. */
export function refreshAntigravityUsage(owner: RuntimeClientTarget): void {
  if (owner.kind === 'local') {
    void appStoreActions.refreshProviderUsage('antigravity')
    return
  }
  void callRuntimeRpc<ProviderAccountsSnapshot>(
    owner,
    'accounts.list',
    { refreshUsage: true, refreshProvider: 'antigravity', displayedAccounts: ['antigravity'] },
    { timeoutMs: 30_000 }
  ).catch(() => {})
}
