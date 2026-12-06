import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexSignInMissingError } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import {
  clearCodexCredentialStoreSignedOut,
  getCodexCredentialStoreClearGeneration,
  isCodexCredentialStoreSignedOutBackedOff,
  recordCodexCredentialStoreSignedOut,
  type CodexCredentialStoreHome
} from './codex-credential-store-signed-out-backoff'
import { codexUnavailable } from './codex-rate-limit-fetch-result'

export function readCodexUsageThroughProcessGate(
  home: string | null | undefined,
  credentialStore: CodexCredentialStoreHome | null,
  probe: () => Promise<ProviderRateLimits>
): Promise<ProviderRateLimits> {
  return withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(home), async () => {
    // A queued poll must reuse a signed-out result from the preceding probe.
    if (credentialStore && isCodexCredentialStoreSignedOutBackedOff(credentialStore)) {
      return codexUnavailable('Codex not signed in', 'unavailable')
    }
    const clearGeneration = credentialStore
      ? getCodexCredentialStoreClearGeneration(credentialStore.home)
      : 0
    const result = await probe()
    if (credentialStore) {
      if (result.status === 'ok') {
        clearCodexCredentialStoreSignedOut(credentialStore.home)
      } else if (isCodexSignInMissingError(result.error)) {
        recordCodexCredentialStoreSignedOut(credentialStore, clearGeneration)
      }
    }
    return result
  })
}
