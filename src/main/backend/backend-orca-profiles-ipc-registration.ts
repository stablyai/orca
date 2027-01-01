import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import { registerOrcaProfileHandlers } from '../ipc/profiles/orca-profiles'
import {
  broadcastOrcaProfileAuthStatusChanged,
  broadcastOrcaProfileSignInProgressChanged
} from '../ipc/profiles/orca-profile-auth-status-broadcast'
import { getOrcaCloudSignInProgress } from '../orca-profiles/cloud-auth/profile-cloud-sign-in-progress'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import { settleCloudSessions } from '../orca-profiles/cloud-session/profile-cloud-session-refresh'
import { withinProfilePersistenceDeadline } from '../orca-profiles/storage/profile-persistence-deadline'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'

export function registerBackendOrcaProfilesIpcHandlers(
  options: Pick<RegisterBackendIpcRowsOptions, 'store' | 'services' | 'runtime' | 'callHost'> & {
    registrar: IpcHandleRegistrar
  }
): () => void {
  const dispose = registerOrcaProfileHandlers(
    options.registrar,
    options.services.orcaAccount,
    (event) => resolveBackendSenderWindow(event.sender) !== null,
    {
      store: options.store,
      canDecodeAvatar: 'checked-by-forwarder',
      beforeProfileSwitch: () => withinProfilePersistenceDeadline(settleCloudSessions),
      onRelaunchCommitted: options.services.fenceCloudForRelaunch,
      onBeforeRelaunch: async () => {
        const { preserveAgentAuthBeforeRestart } =
          await import('../providers/accounts/agent-auth-restart-preservation')
        await Promise.all([
          preserveAgentAuthBeforeRestart({
            codexRuntimeHome: options.services.codexRuntimeHome,
            store: options.store
          }),
          options.runtime.parts.bots.records.slackIcons.shownRecords.finalSave()
        ])
      },
      scheduleProfileRelaunch: async (reason, sender, notice) => {
        const exit = await options.callHost({
          op: 'profileRelaunch',
          reason,
          senderId: sender.id,
          notice
        })
        if (exit !== 'relaunching' && exit !== 'relaunch-failed') {
          throw new Error('invalid_profile_relaunch_response')
        }
        return exit
      }
    }
  )
  // Replacement backends must clear the previous browser wait in surviving windows.
  broadcastOrcaProfileAuthStatusChanged()
  broadcastOrcaProfileSignInProgressChanged(getOrcaCloudSignInProgress())
  return dispose
}
