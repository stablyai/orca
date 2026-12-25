import {
  HOST_SETTINGS_TIMEOUT_MS,
  readHostSettings
} from '@/components/settings/host-scope/host-settings-read'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AutomaticAccountSwitchProvider } from '../../../../../shared/settings/host-owned-settings'
import {
  readPausedAccountIds,
  type PausedAccounts
} from '../../../../../shared/settings/paused-accounts'

const lastResumeByHost = new Map<string, Promise<void>>()

async function resume(
  target: RuntimeClientTarget,
  provider: AutomaticAccountSwitchProvider,
  accountId: string | null
): Promise<void> {
  const without = (settings: { pausedAccounts?: PausedAccounts }) => ({
    pausedAccounts: {
      [provider]: [...readPausedAccountIds(settings, provider)].filter((id) => id !== accountId)
    }
  })
  if (target.kind === 'local') {
    await appStoreActions.updateSettingsOrThrow(without(useAppStore.getState().settings ?? {}))
    return
  }
  const expectedEnvironmentPairingRevision = getRuntimeEnvironmentRevision(target.environmentId)
  const { settings } = await readHostSettings(target.environmentId, true).result
  await callRuntimeRpc(target, 'settings.update', without(settings), {
    timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
    expectedEnvironmentPairingRevision
  })
}

/** Lets automatic switching use the account again on the host that owns it. */
export function resumePausedAccount(...args: Parameters<typeof resume>): Promise<void> {
  // Why one at a time: each write replaces the provider's whole list, so two at once would undo each other.
  const host = getRuntimeTargetHostId(args[0])
  const next = (lastResumeByHost.get(host) ?? Promise.resolve()).then(() => resume(...args))
  lastResumeByHost.set(
    host,
    next.catch(() => {})
  )
  return next
}
