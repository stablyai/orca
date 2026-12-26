import { setXtermFastPath } from '../daemon/emulation/xterm-fast-path-switch'
import { evaluateBunAotStagedHelper } from '#shared/runtime/bun-aot-rollout-policy'
import type { Store } from '../persistence/loading-store/store'
import { readInstallId } from '../telemetry/install-id'
import { bunAotRolloutBucket } from '../bun-runtime/bun-aot-rollout-policy-live-update'
import {
  getActiveStagedHelperPolicy,
  loadCachedStagedHelperPolicy,
  onStagedHelperPolicyAdopted
} from '../bun-runtime/bun-aot-staged-rollout'

/**
 * Decides whether Node terminals use xterm's fast path. It shares the staged-helper policy file with
 * the Bun rollout but nothing else: Bun's opt-in, opt-out, kill switch and failures do not count.
 */
export async function prepareNodeTerminalFastPath(
  store: Store,
  options: { userDataPath: string; appVersion: string; isPackaged: boolean }
): Promise<void> {
  const bucket = bunAotRolloutBucket(readInstallId(store))
  const decide = (): void =>
    setXtermFastPath(
      evaluateBunAotStagedHelper({
        helper: 'node-terminal-fast-path',
        optIn: false,
        optOut: false,
        bucket,
        policy: getActiveStagedHelperPolicy()
      }).enabled
    )
  onStagedHelperPolicyAdopted(decide)
  if (options.isPackaged) {
    await loadCachedStagedHelperPolicy(options.userDataPath, options.appVersion)
  }
  decide()
}
