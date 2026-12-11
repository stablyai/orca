import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '../../store'
import type { BotDeepLinkOutcome } from '../../../../shared/bot-deep-link'
import {
  CONNECTOR_SETTINGS_PANE,
  connectorConnectedMessage,
  connectorTripErrorMessage
} from '@/components/bots/connector-trip-copy'
import { redeemConnectorLink } from '@/lib/connector-connect-state'
import { isConnectorSetupOpen } from '@/lib/connector-setup-open'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { readTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

export function openBotLink(outcome: BotDeepLinkOutcome): void {
  if (outcome.kind === 'chat') {
    // The chat path every session list uses: it reveals a closed tab and explains its own failures.
    // Main found the link in this app's own store, so the chat is this app's, whatever is selected.
    const { workspaceId, sessionId, itemId } = outcome
    void Promise.all([
      import('@/lib/agent-session/open/bot-link-item-target'),
      import('@/lib/agent-session/open/activate-ai-vault-structured-session'),
      import('@/lib/bot-hosts')
    ]).then(([{ targetBotLinkItem }, { activateAiVaultStructuredSession }, { botHostTarget }]) => {
      targetBotLinkItem(sessionId, itemId)
      void activateAiVaultStructuredSession(
        { structuredSession: { workspaceId, sessionId } },
        undefined,
        botHostTarget(LOCAL_EXECUTION_HOST_ID)
      )
    })
  } else if (outcome.kind === 'home') {
    void import('@/lib/bot-link-open').then(({ openBotLinkHome }) =>
      openBotLinkHome(outcome.botId, outcome.conversation ?? null)
    )
  } else if (outcome.kind === 'bot-item') {
    void import('@/lib/bot-link-open').then(({ openBotLinkItem }) =>
      openBotLinkItem(outcome.botId, outcome.botItem)
    )
  } else if (outcome.kind === 'missing') {
    toast.info(translate('bots.deepLink.missing', "That conversation isn't open on this computer."))
  } else if (outcome.kind === 'bot-share') {
    // Straight to the review: no model turn, nothing created until the owner's Create.
    void import('@/components/bots/sharing/bot-share-receive-open').then(({ openBotShareLink }) =>
      openBotShareLink(outcome.shareId)
    )
  } else if (outcome.kind === 'access-request') {
    void import('@/lib/bot-link-open').then(({ openAccessRequestLink }) =>
      openAccessRequestLink(outcome.token)
    )
  } else if (outcome.kind === 'connector-link') {
    // The "Open Orca" fallback of a connect trip: redeemed at once; an open setup dialog carries on.
    const { source, token } = outcome
    if (source === 'slack' && !readTeamSharingOffered()) {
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
