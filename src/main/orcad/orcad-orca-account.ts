import { redeclarePairedDesktopAccounts } from '../runtime/environments/connections/runtime-environment-request-connections'
import { refreshSharedHosts } from '../bots/shared-with-me/runtime-environment-shared-hosts'
import type { OpenAccountBrowser } from '../orca-profiles/cloud-console/cloud-console-link'
import { ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL } from '#shared/orca-profiles/orca-profile-channels'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { botAccountSwitchBlocker } from '../bots/chats/bot-account-switch-blocker'
import { OrcaAccountService } from '../orca-profiles/orca-account-service'
import { flushUnsavedCloudSessions } from '../orca-profiles/cloud-session/profile-cloud-session-owner'
import { installOrcaServerSignIn, OrcaServerSignIn } from '../orca-profiles/orca-server-sign-in'
import { setBotToolSignInBrowser } from '../bots/tool-oauth/bot-tool-sign-in-browser-slot'
import { GoogleConnect, installGoogleConnect } from '../google/google-connect'
import type { BotController } from '../bots/core/bot-controller'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { OrcadRelay } from './orcad-relay'
import type { BackendServiceCleanup } from '../backend/service-composition'
import { orcadServedProfileId } from './orcad-served-profile'
import type * as OrcadConnector from './orcad-connector'
import { scheduleTeamPolicyRefresh } from '../orca-profiles/cloud-auth/team-policy-refresh'

export type DesktopAccountBrowsers = {
  openAccount: OpenAccountBrowser
  openSignIn: (url: string) => Promise<void>
}

/** The daemon's relay host and its Orca account, which signs the relay in and out. */
export async function installOrcadRelayAndAccount(
  runtime: Parameters<typeof installOrcadOrcaAccount>[0],
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  browsers?: DesktopAccountBrowsers
): Promise<{ relay: OrcadRelay; orcaAccount: OrcaAccountService }> {
  const { createOrcadRelay } = await import('./orcad-relay')
  const relay = createOrcadRelay(registerCleanup)
  const orcaAccount = installOrcadOrcaAccount(runtime, relay, registerCleanup, browsers)
  return { relay, orcaAccount }
}

/** The daemon's connector host, loaded on first use like its relay. */
export async function installOrcadConnectorHost(
  ...args: Parameters<typeof OrcadConnector.installOrcadConnector>
): Promise<ReturnType<typeof OrcadConnector.installOrcadConnector>> {
  const { installOrcadConnector } = await import('./orcad-connector')
  return installOrcadConnector(...args)
}

/** Only the desktop host can start browser sign-in here. */
export function installOrcadOrcaAccount(
  runtime: {
    parts: {
      bots: {
        records: Pick<BotController, 'list'>
        serveOrcaProfile: (profileId: string) => void
        getConnectorCloud: () => Pick<
          ConnectorCloud,
          'accountChanged' | 'signOutStarted' | 'signOutFinished' | 'signedIn'
        > | null
      }
    }
  },
  relay: Pick<OrcadRelay, 'accountChanged' | 'signOutStarted'>,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  browsers?: DesktopAccountBrowsers,
  /** The profile orcad serves, chosen at startup. */
  profileId = orcadServedProfileId()
): OrcaAccountService {
  if (profileId) {
    runtime.parts.bots.serveOrcaProfile(profileId)
  }
  const account = new OrcaAccountService({
    openBrowser:
      browsers?.openAccount ??
      (async () => {
        throw new Error(
          'This server has no browser. Sign it in from a paired client or `orca auth login`.'
        )
      }),
    accountBoundLinks: botAccountSwitchBlocker({
      bots: () => runtime.parts.bots.records,
      profileId: () => profileId
    }),
    // A sign-out or switch on this server stops its relay and connector at once, as on the desktop.
    hooks: {
      onAuthMutation: () => {
        relay.accountChanged()
        runtime.parts.bots.getConnectorCloud()?.accountChanged()
        refreshSharedHosts()
        redeclarePairedDesktopAccounts()
        broadcastToAllWindows(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL)
      },
      onSignedIn: () => runtime.parts.bots.getConnectorCloud()?.signedIn(),
      onBeforeSignOut: () => {
        relay.signOutStarted()
        runtime.parts.bots.getConnectorCloud()?.signOutStarted()
        refreshSharedHosts()
      },
      onAfterSignOut: () => {
        runtime.parts.bots.getConnectorCloud()?.signOutFinished()
        refreshSharedHosts()
        redeclarePairedDesktopAccounts()
        broadcastToAllWindows(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL)
      }
    }
  })
  const server = new OrcaServerSignIn({ account })
  installOrcaServerSignIn(server)
  server.startDailyRefresh()
  registerCleanup(scheduleTeamPolicyRefresh(account))
  // A rotation saved only in memory would be replayed after restart and end the session family.
  getAppEnvironment().onWillQuit(flushUnsavedCloudSessions)
  registerCleanup(() => installOrcaServerSignIn(null))
  installGoogleConnect(new GoogleConnect({ openBrowser: browsers?.openSignIn }))
  if (browsers) {
    setBotToolSignInBrowser(browsers.openSignIn)
    registerCleanup(() => setBotToolSignInBrowser(null))
  }
  registerCleanup(() => installGoogleConnect(null))
  return account
}
