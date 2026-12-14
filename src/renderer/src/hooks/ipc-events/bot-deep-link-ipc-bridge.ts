import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '../../store'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { readBots } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import type { BotDeepLinkOutcome } from '../../../../shared/bot-deep-link'
import { watchAccessRequests } from '@/lib/bot-access-requests'
import {
  logBotDeepLinkOutcome,
  openAccessRequestLink,
  openBotLinkHome,
  openBotLinkItem
} from '@/lib/bot-link-open'
import { openBotShareLink } from '@/components/bots/sharing/bot-share-receive-open'
import {
  CONNECTOR_SETTINGS_PANE,
  connectorConnectedMessage,
  connectorTripErrorMessage
} from '@/components/bots/connector-trip-copy'
import { redeemConnectorLink } from '@/lib/connector-connect-state'
import { isConnectorSetupOpen } from '@/lib/connector-setup-open'
import { botHostTarget } from '@/lib/bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { readTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

function openBotLink(outcome: BotDeepLinkOutcome): void {
  console.info('[bot-deep-link] received', {
    kind: outcome.kind,
    ...('botId' in outcome ? { botId: outcome.botId } : {}),
    ...(outcome.kind === 'bot-item' ? { botItem: outcome.botItem } : {})
  })
  if (outcome.kind === 'chat') {
    // The chat path every session list uses: it reveals a closed tab and explains its own failures.
    // Main found the link in this app's own store, so the chat is this app's, whatever is selected.
    const { workspaceId, sessionId, itemId } = outcome
    const bot = findBotByWorkspace(readBots(), workspaceId, LOCAL_EXECUTION_HOST_ID)
    if (
      bot &&
      routeBotOpen(bot, { kind: 'chat', sessionId, ...(itemId ? { itemId } : {}) }, (ok) =>
        logBotDeepLinkOutcome('chat', ok ? 'opened' : 'failed', { sessionId })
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
      (error: unknown) => logBotDeepLinkOutcome('chat', 'failed', { sessionId, error })
    )
  } else if (outcome.kind === 'home') {
    void openBotLinkHome(outcome.botId, outcome.conversation ?? null)
  } else if (outcome.kind === 'bot-item') {
    void openBotLinkItem(outcome.botId, outcome.botItem)
  } else if (outcome.kind === 'missing') {
    toast.info(translate('bots.deepLink.missing', "That conversation isn't open on this computer."))
    logBotDeepLinkOutcome('missing', 'missing')
  } else if (outcome.kind === 'bot-share') {
    // Straight to the review: no model turn, nothing created until the owner's Create.
    openBotShareLink(outcome.shareId)
    logBotDeepLinkOutcome('bot-share', 'opened')
  } else if (outcome.kind === 'access-request') {
    void openAccessRequestLink(outcome.token)
  } else if (outcome.kind === 'connector-link') {
    // The "Open Orca" fallback of a connect trip: redeemed at once; an open setup dialog carries on.
    const { source, token } = outcome
    if (source === 'slack' && !readTeamSharingOffered()) {
      logBotDeepLinkOutcome('connector-link', 'cancelled', { source })
      return
    }
    void redeemConnectorLink(source, token).then((result) => {
      logBotDeepLinkOutcome('connector-link', result.ok ? 'opened' : 'failed', { source })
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

/** Pulls until none is left, since one doorbell can stand for two links. */
function pullBotLink(): void {
  void window.api.ui
    .consumePendingBotLink()
    .then((outcome) => {
      if (outcome) {
        openBotLink(outcome)
        pullBotLink()
      }
    })
    .catch((error: unknown) => logBotDeepLinkOutcome('consume', 'failed', { error }))
}

/** "Open in Orca" on a bot's thread: main holds the link until this window can show its tab. */
export function registerBotDeepLinkIpcBridge(unsubs: (() => void)[]): void {
  // Startup restoration replaces tabs; keep the link in main until it finishes.
  if (!useAppStore.getState().workspaceSessionReady) {
    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.workspaceSessionReady) {
        unsubscribe()
        registerBotDeepLinkIpcBridge(unsubs)
      }
    })
    unsubs.push(unsubscribe)
    return
  }
  unsubs.push(watchAccessRequests())
  unsubs.push(window.api.ui.onBotLinkPending(pullBotLink))
  pullBotLink()
}
