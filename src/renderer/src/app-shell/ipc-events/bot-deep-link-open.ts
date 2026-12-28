import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { readBots } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import type { BotDeepLinkOutcome } from '../../../../shared/bot-deep-link'
import {
  openAccessRequestLink,
  openBotLinkHome,
  openBotLinkItem
} from '@/app-shell/ipc-events/bot-link-open'
import { logBotDeepLinkOutcome, logBotDeepLinkReceived } from '@/lib/bot-link-open-feedback'
import { openBotShareLink } from '@/components/bots/sharing/bot-share-receive-open'
import {
  CONNECTOR_SETTINGS_PANE,
  connectorConnectedMessage,
  connectorTripErrorMessage
} from '@/components/bots/connectors/connector-trip-copy'
import { openTeamsSetup } from '@/components/bots/teams/teams-setup-request'
import { redeemConnectorLink } from '@/lib/connector-connect-state'
import { connectorReturnHost } from '@/lib/connector-return-host'
import { isConnectorSetupOpen } from '@/lib/connector-setup-open'
import { botHostTarget } from '@/lib/bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { readTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

export function openBotLink(outcome: BotDeepLinkOutcome): void {
  if (outcome.kind === 'chat' || outcome.kind === 'home' || outcome.kind === 'bot-item') {
    logBotDeepLinkReceived({
      kind: outcome.kind,
      ...('botId' in outcome ? { botId: outcome.botId } : {}),
      ...(outcome.kind === 'bot-item' ? { botItem: outcome.botItem } : {})
    })
  }
  if (outcome.kind === 'chat') {
    // The chat path every session list uses: it reveals a closed tab and explains its own failures.
    // Main found the link in this app's own store, so the chat is this app's, whatever is selected.
    const { workspaceId, sessionId, itemId } = outcome
    const bot = findBotByWorkspace(readBots(), workspaceId, LOCAL_EXECUTION_HOST_ID)
    if (
      bot &&
      routeBotOpen(bot, { kind: 'chat', sessionId, ...(itemId ? { itemId } : {}) }, (ok) =>
        logBotDeepLinkOutcome('chat', ok ? 'routed' : 'failed', { sessionId })
      )
    ) {
      return
    }
    targetBotLinkItem(sessionId, outcome.itemId)
    void activateAiVaultStructuredSession(
      { structuredSession: { workspaceId, sessionId } },
      undefined,
      botHostTarget(LOCAL_EXECUTION_HOST_ID)
    ).then(
      (opened) => logBotDeepLinkOutcome('chat', opened ? 'opened' : 'failed', { sessionId }),
      (error: unknown) => logBotDeepLinkOutcome('chat', 'failed', { sessionId }, error)
    )
  } else if (outcome.kind === 'home') {
    void openBotLinkHome(outcome.botId, outcome.conversation ?? null)
  } else if (outcome.kind === 'bot-item') {
    void openBotLinkItem(outcome.botId, outcome.botItem)
  } else if (outcome.kind === 'missing') {
    toast.info(translate('bots.deepLink.missing', "That conversation isn't open on this computer."))
  } else if (outcome.kind === 'bot-share') {
    // Straight to the review: no model turn, nothing created until the owner's Create.
    openBotShareLink(outcome.shareId)
  } else if (outcome.kind === 'access-request') {
    void openAccessRequestLink(outcome.token)
  } else if (outcome.kind === 'connector-link') {
    // The "Open Orca" fallback of a connect trip: redeemed at once; an open setup dialog carries on.
    const { source, token } = outcome
    if (source === 'slack' && !readTeamSharingOffered()) {
      return
    }
    if (source === 'teams') {
      // An open setup carries on by itself; a link no sign-in here waits for says nothing, as it may
      // reach an account Teams is off for.
      const wasOpen = isConnectorSetupOpen()
      const route = connectorReturnHost(source)
      const hostId = typeof route === 'string' ? route : route?.hostId
      void redeemConnectorLink(source, token).then((result) => {
        const setup = result.ok ? result.value.teamsSetup : undefined
        const bot =
          setup && readBots().find((entry) => entry.id === setup.botId && entry.hostId === hostId)
        // Open before means closed meanwhile, and it stays closed.
        if (bot && !wasOpen && !isConnectorSetupOpen()) {
          openTeamsSetup(bot, setup.company.companyId)
        }
      })
      return
    }
    void redeemConnectorLink(source, token).then((result) => {
      if (isConnectorSetupOpen()) {
        return
      }
      if (!result.ok) {
        toast.error(connectorTripErrorMessage(source, result.error, null))
        return
      }
      toast.success(connectorConnectedMessage(source))
      const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
      openSettingsTarget({ pane: CONNECTOR_SETTINGS_PANE[source], repoId: null })
      openSettingsPage()
    })
  }
}
