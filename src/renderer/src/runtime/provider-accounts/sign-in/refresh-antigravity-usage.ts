import type { AntigravityAccountTarget } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { requestWslAntigravityOwnerUsage } from '../observations/wsl-antigravity-owner-usage-store'
import { isAntigravityDistroTarget } from '@/components/status-bar/usage/use-wsl-antigravity-owner-usage'
import type { ProviderAccountsSnapshot } from '../observations/runtime-provider-accounts-client'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { readAgyListState } from './agy-account-list-store'

/** Re-reads quota for the section's own target, including the unsaved current agy login.
 *  A local WSL section forces its dedicated distro lane unless that distro is already the
 *  desktop's live lane; a remote host refreshes through accounts.list. Never saves an account. */
export function refreshAntigravityUsage(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): void {
  if (owner.kind === 'local') {
    if (target.runtime === 'wsl') {
      // A default-distro section resolves through the same list snapshot the WSL read uses;
      // unresolved, it must not silently refresh the global lane for the wrong distro.
      const distro =
        target.wslDistro?.trim() || readAgyListState(owner, target)?.resolvedWslDistro?.trim() || ''
      if (!distro) {
        return
      }
      if (!isAntigravityDistroTarget(useAppStore.getState().rateLimits, distro)) {
        void requestWslAntigravityOwnerUsage(distro, true).catch(() => {})
        return
      }
    }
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
