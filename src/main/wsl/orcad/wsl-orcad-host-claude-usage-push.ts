/** Gives a WSL host this desktop's "Check Claude usage" switch. Apart from the account push, whose
 *  account preparation can fail or hang: turning the switch off must still reach the host. */
import { HOST_CLAUDE_USAGE_READS_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { WslOrcadHostAccountPush } from './wsl-orcad-host-account-push'
import {
  createWslOrcadHostPushQueue,
  pushToWslOrcadHostWithRetry,
  WSL_HOST_PUSH_RETRY_DELAYS_MS
} from './wsl-orcad-host-push-retry'

const queue = createWslOrcadHostPushQueue()

/** Reads the switch when sent, so quick toggles end on the latest value. */
export function pushWslOrcadHostClaudeUsageReads(
  push: Pick<WslOrcadHostAccountPush, 'environmentId' | 'hostSupports' | 'call'>,
  readAllowed: () => boolean,
  retryDelaysMs: readonly number[] = WSL_HOST_PUSH_RETRY_DELAYS_MS
): Promise<void> {
  return pushToWslOrcadHostWithRetry(
    queue,
    push.environmentId,
    async () => {
      const verdict = await push.hostSupports(HOST_CLAUDE_USAGE_READS_RUNTIME_CAPABILITY)
      if (verdict === 'unknown') {
        throw new Error('The host did not report its capabilities.')
      }
      // An older host never reads usage.
      if (verdict === 'unsupported') {
        return
      }
      const response = await push.call('accounts.setHostClaudeUsageReads', {
        allowed: readAllowed()
      })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
    },
    (error) => {
      console.warn(
        `[wsl-hosts] Could not copy the Claude usage switch to ${push.environmentId}:`,
        error
      )
    },
    retryDelaysMs
  )
}
