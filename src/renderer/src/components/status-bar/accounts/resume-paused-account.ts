import {
  HOST_SETTINGS_TIMEOUT_MS,
  readHostSettings
} from '@/components/settings/host-scope/host-settings-read'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  captureRuntimeTargetPairing,
  type RuntimeTargetPairing
} from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { appStoreActions } from '@/store/actions'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { AutomaticAccountSwitchProvider } from '#shared/settings/host-owned-settings'
import { readPausedAccountIds, type PausedAccounts } from '#shared/settings/paused-accounts'

const resumesByHost = new Map<string, Promise<void>>()

async function resume(
  { target, assertCurrent }: RuntimeTargetPairing<RuntimeClientTarget>,
  provider: AutomaticAccountSwitchProvider,
  accountId: string | null
): Promise<void> {
  const without = (settings: { pausedAccounts?: PausedAccounts }) => ({
    pausedAccounts: {
      [provider]: [...readPausedAccountIds(settings, provider)].filter((id) => id !== accountId)
    }
  })
  if (target.kind === 'local') {
    // Why not the store: it misses a save that overlapped another settings write.
    await appStoreActions.updateSettingsOrThrow(without(await window.api.settings.get()))
    return
  }
  assertCurrent()
  const { settings } = await readHostSettings(target.environmentId, true).result
  assertCurrent()
  await callRuntimeRpc(target, 'settings.update', without(settings), {
    timeoutMs: HOST_SETTINGS_TIMEOUT_MS
  })
}

/** Lets automatic switching use the account again on the host that owns it. */
export function resumePausedAccount(
  owner: RuntimeClientTarget,
  provider: AutomaticAccountSwitchProvider,
  accountId: string | null
): Promise<void> {
  // Why before queueing: a host re-paired while this waits is another machine, and must not get the write.
  const pairing = captureRuntimeTargetPairing(owner)
  // Why one at a time: each write replaces the provider's whole list, so two at once would undo each other.
  return runKeyedSerializedOperation(resumesByHost, getRuntimeTargetHostId(owner), () =>
    resume(pairing, provider, accountId)
  )
}
