import type { OrcaRuntimeService } from '../../../orca-runtime'
import { WORKER_ACCOUNT_AGENTS } from '#shared/orchestration/worker-accounts/worker-account-grant'
import {
  rememberWorkerAccountsSnapshot,
  selectedWorkerAccountId,
  type AccountsSnapshotRuntime
} from '../../worker-accounts/worker-account-room'
import type { CredentialGatewayLaunchTokens } from '../../../../credential-gateway/credential-gateway-launch-tokens'

const SELECTION_KEY = /^active(Claude|Codex)ManagedAccountId/

/**
 * Workers started on the coordinator's selected account follow it, as its own chats do: when the
 * selection changes, their launches move to the new account at their next model call. Workers
 * pinned to one account stay. Returns the stop.
 */
export function followGatewaySelection(
  runtime: AccountsSnapshotRuntime & {
    parts: { host: Pick<OrcaRuntimeService['parts']['host'], 'requireStore'> }
  },
  tokens: CredentialGatewayLaunchTokens,
  log: (line: string) => void
): () => void {
  let queue: Promise<void> = Promise.resolve()
  const reconcile = async (): Promise<void> => {
    const snapshot = rememberWorkerAccountsSnapshot(await runtime.parts.host.accounts.getSnapshot())
    for (const agent of WORKER_ACCOUNT_AGENTS) {
      const selected = selectedWorkerAccountId(snapshot, agent)
      const moved = selected === undefined ? 0 : tokens.followSelection(agent, selected)
      if (moved > 0) {
        log(`${moved} ${agent} launch(es) follow the selected account`)
      }
    }
  }
  // One at a time, so an older read never lands after a newer one.
  const run = (): void => {
    queue = queue.then(reconcile).catch((error: unknown) => {
      console.warn('[credential-gateway] could not follow the selected account', error)
    })
  }
  run()
  const stop = runtime.parts.host.requireStore().onSettingsChanged?.((updates) => {
    if (Object.keys(updates).some((key) => SELECTION_KEY.test(key))) {
      run()
    }
  })
  return stop ?? (() => {})
}
