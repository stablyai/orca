import { backfillControllerBotLinkOwners } from '../../shared/bot-link-owners'
import { OrcaAccountService } from '../orca-profiles/orca-account-service'
import {
  mainProcessConnectorCloud,
  refreshSharedBotHosts
} from './cloud-startup/main-process-connector-startup'
import { mainProcessState as state } from './main-process-state'
import { redeclarePairedDesktopAccounts } from '../ipc/runtime-environments/connections/runtime-environment-request-connections'
import { broadcastOrcaProfileAuthStatusChanged } from '../ipc/profiles/orca-profile-auth-status-broadcast'
import { scheduleTeamPolicyRefresh } from '../orca-profiles/cloud-auth/team-policy-refresh'

export function createDesktopOrcaAccountService(
  openBrowser: (url: string) => Promise<void>
): OrcaAccountService {
  const account = new OrcaAccountService({
    openBrowser,
    activeProfileId: () => state.activeOrcaProfile?.profile.id ?? null,
    hooks: {
      onBeforeAccountLeave: async (leaving) => {
        state.core.runtime?.getWebhooks()?.backfillOwner(leaving)
        if (state.core.runtime?.bots) {
          await backfillControllerBotLinkOwners(state.core.runtime.bots, leaving)
        }
      },
      onAuthMutation: () => {
        // An auth change retries relay installation after launch-time failure.
        state.core.relayHost?.accountChanged()
        mainProcessConnectorCloud()?.accountChanged()
        void refreshSharedBotHosts()
        redeclarePairedDesktopAccounts()
        broadcastOrcaProfileAuthStatusChanged()
      },
      onSignedIn: () => mainProcessConnectorCloud()?.signedIn(),
      // Only sign-out fences paired phones; reasonless quit/relaunch must not look like logout.
      onBeforeSignOut: async () => {
        state.core.relayHost?.signOutStarted()
        mainProcessConnectorCloud()?.signOutStarted()
        // Sharing hides and clears now, not once the logout or switch request returns.
        await refreshSharedBotHosts()
      },
      onAfterSignOut: () => {
        mainProcessConnectorCloud()?.signOutFinished()
        void refreshSharedBotHosts()
        redeclarePairedDesktopAccounts()
      }
    }
  })
  state.core.stopTeamPolicyRefresh?.()
  state.core.stopTeamPolicyRefresh = scheduleTeamPolicyRefresh(account)
  return account
}
