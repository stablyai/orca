import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { readBots } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import type { BotDeepLinkOutcome } from '#shared/bot-deep-link'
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
import { isAccountLinkOpen, openAccountLink } from '@/components/bots/connectors/account-link-open'
import { openTeamsSetup } from '@/components/bots/teams/teams-setup-request'
import { redeemConnectorLink, redeemTeamsLink } from '@/lib/bots/connectors/connector-connect-state'
import { isConnectorSetupOpen } from '@/lib/connector-setup-open'
import { botHostTarget } from '@/lib/bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { normalizeShareEmail } from '#shared/bots/sharing/bot-share-email'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { isBotsInviteBlocked } from '@/components/bots/sharing/HiddenBotsInviteNoticeGate'
import {
  enableAndRevealBots,
  revealWorkspaceSidebar
} from '@/components/bots/sharing/HiddenBotsInvitePill'
import { botsFolded } from '@/components/bots/sidebar/reveal-bot-sidebar-row'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { sidebarSectionVisibility } from '@/lib/sidebar-section-visibility'
import {
  readSharedBotRequests,
  readTeamSharingOffered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

const MAX_INVITE_EMAIL_CHARS = 40

function truncateInviteEmail(email: string): string {
  return email.length <= MAX_INVITE_EMAIL_CHARS
    ? email
    : `${email.slice(0, 19)}…${email.slice(-20)}`
}

function openAccountSettings(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({ pane: 'orca-account', repoId: null })
  openSettingsPage()
}

async function openBotInviteLink(email: string): Promise<void> {
  const shortEmail = truncateInviteEmail(email)
  const auth = await useAppStore.getState().fetchOrcaProfileAuthStatus('initial')
  if (auth?.state !== 'connected' || !auth.cloud?.email) {
    toast.info(
      translate('bots.deepLink.inviteSignIn', 'Sign in with {{email}} to view invites.', {
        email: shortEmail
      }),
      {
        action: {
          label: translate('bots.slack.connection.signIn', 'Sign in'),
          onClick: openAccountSettings
        }
      }
    )
    return
  }
  if (normalizeShareEmail(auth.cloud.email) !== email) {
    toast.info(
      translate('bots.deepLink.inviteWrongAccount', 'Invite is for {{email}}.', {
        email: shortEmail
      }),
      {
        action: {
          label: translate('bots.deepLink.inviteAccount', 'Account'),
          onClick: openAccountSettings
        }
      }
    )
    return
  }
  if (isBotsInviteBlocked(auth)) {
    toast.info(
      translate('bots.deepLink.inviteBotsDisabledByTeam', 'Bots are turned off by your team.')
    )
    return
  }
  revealWorkspaceSidebar()
  const state = useAppStore.getState()
  if (sidebarSectionVisibility(state.settings, selectBotsEnabled(state)).bots) {
    if (botsFolded(state)) {
      state.toggleCollapsedGroup(BOTS_GROUP_KEY)
    }
    return
  }
  if (readSharedBotRequests().length > 0) {
    return
  }
  const botsDisabled = state.settings?.botsEnabled === false
  toast.info(
    botsDisabled
      ? translate('bots.deepLink.inviteEnableBots', 'Turn on Bots to see invites.')
      : translate('bots.deepLink.inviteShowBots', 'Show Bots to see invites.'),
    {
      action: {
        label: botsDisabled
          ? translate('bots.deepLink.inviteEnableBotsAction', 'Enable Bots')
          : translate('bots.deepLink.inviteShowBotsAction', 'Show Bots'),
        onClick: enableAndRevealBots
      }
    }
  )
}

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
  } else if (outcome.kind === 'bot-invite') {
    void openBotInviteLink(outcome.email)
  } else if (outcome.kind === 'access-request') {
    void openAccessRequestLink(outcome.token)
  } else if (outcome.kind === 'account-link') {
    void openAccountLink(outcome.source, outcome.pressed)
  } else if (outcome.kind === 'connector-link') {
    // The "Open Orca" fallback of a connect trip: redeemed at once; an open setup dialog carries on.
    const { source, token } = outcome
    if (source === 'slack' && !readTeamSharingOffered()) {
      return
    }
    if (source === 'teams') {
      // An open setup carries on by itself.
      const wasOpen = isConnectorSetupOpen()
      void redeemTeamsLink(token).then((ended) => {
        const setup = ended?.link.teamsSetup
        const bot =
          setup &&
          readBots().find((entry) => entry.id === setup.botId && entry.hostId === ended.hostId)
        // Open before means closed meanwhile, and it stays closed.
        if (bot && !wasOpen && !isConnectorSetupOpen()) {
          openTeamsSetup(bot, setup.company.companyId)
        }
      })
      return
    }
    void redeemConnectorLink(source, token).then((result) => {
      if (isConnectorSetupOpen() || isAccountLinkOpen()) {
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
