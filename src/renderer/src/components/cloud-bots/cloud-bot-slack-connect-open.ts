// `orca://slack/connect`, from a cloud bot's "Link your Slack account" in Slack: Settings › Orca
// account, where Linked accounts lives, with Sign in with Slack already started on this computer.
// The trip itself proves who they are in Slack; nothing comes from the link.
import { useAppStore } from '@/store'
import { startConnectorConnect } from '@/lib/connector-connect-state'
import { readTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { cloudBotsAccessFor } from './use-cloud-bots-access'
import { closeCloudBotPage } from './cloud-bot-page-open'

/** Linked accounts' Slack row is offered: with team sharing, or with Orca Cloud bots. */
export function slackLinkOffered(): boolean {
  return (
    readTeamSharingOffered() ||
    cloudBotsAccessFor(useAppStore.getState().orcaProfileAuthStatus) !== 'off'
  )
}

export function openSlackConnectLink(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  // A cloud bot's page is a dialog over everything; Settings would open under it.
  closeCloudBotPage()
  openSettingsTarget({ pane: 'orca-account', repoId: null })
  openSettingsPage()
  // Signed out or without Slack linking here, the pane says so and its Link stays the way in.
  if (slackLinkOffered()) {
    void startConnectorConnect(LOCAL_EXECUTION_HOST_ID, 'slack')
  }
}
