// "Open in Orca" and "Review in Orca" across this computer and every paired server, as the phone resolves them.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import { BOT_ACCESS_LINK_COPY } from '../../../shared/bots/bot-access-link-copy'
import {
  redeemOnFirstHost,
  resolveAccessRequestNotHere,
  resolveBotLink,
  type BotLinkHostAnswer,
  type BotLinkResolution
} from '../../../shared/bots/bot-link-resolution'
import { openBotItemNumber, type BotItemNumberOpen } from '@/components/bots/items/bot-item-open'
import type { BotAccessRedeemOutcome } from '../../../shared/connector-bot-access-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { reviewAccessRequest } from './bot-access-requests'
import {
  readBotHostIds,
  readBotHostState,
  readHostBots,
  readLiveBotHostIds,
  readUpdateNeededBotHosts
} from './bot-catalog-snapshot'
import { openBotHome, openBotHomeTab, refreshBots } from './bot-catalog'
import { botHostTarget, botTarget } from './bot-hosts'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from './agent-session/open/activate-ai-vault-structured-session'
import { pairedBotThreadOpenDeps } from './agent-session/open/open-existing-structured-session'
import { activateStructuredAgentSessionById } from './agent-session/structured-agent-session-tab-activation'
import { isHome } from '../../../shared/bots/bot-homes'
import type { BotDeepLink } from '../../../shared/bot-deep-link'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  bindPendingBotThreadChat,
  bindPendingBotThreadHost,
  cancelPendingBotThreadOpen,
  runBotThreadOpen
} from './agent-session/open/bot-thread-open-lifecycle'
import {
  withBotThreadOpenNavigation,
  type BotThreadNavigate
} from './agent-session/open/bot-thread-open-navigation'

type LinkConversation = NonNullable<BotDeepLink['conversation']>

function sayThreadMissing(): void {
  toast.info(translate('bots.deepLink.missing', "That conversation isn't open on this computer."))
}

/** Every bot host's answer from the catalog: a disconnected server can't say, an older one can't list. */
function botLinkHostAnswers(): BotLinkHostAnswer<Bot, ExecutionHostId>[] {
  return [
    ...readBotHostIds().map((hostId): BotLinkHostAnswer<Bot, ExecutionHostId> => ({
      hostId,
      answer:
        readBotHostState(hostId) === 'live'
          ? { kind: 'bots', bots: readHostBots(hostId) }
          : { kind: 'unreachable' }
    })),
    ...readUpdateNeededBotHosts().map((hostId): BotLinkHostAnswer<Bot, ExecutionHostId> => ({
      hostId,
      answer: { kind: 'no-capability' }
    }))
  ]
}

function hostNames(hostIds: readonly ExecutionHostId[]): string {
  const state = useAppStore.getState()
  return hostIds.map((hostId) => selectExecutionHostDisplayLabel(state, hostId)).join(', ')
}

function sayUnreachable(hostIds: readonly ExecutionHostId[]): void {
  toast.info(
    translate(
      'bots.deepLink.unreachable',
      "Couldn't reach {{hosts}}. The bot may be there; open the link again once it's back.",
      { hosts: hostNames(hostIds) }
    )
  )
}

/** The chat a server bot's home linked to the thread, read fresh from the server's folders. */
async function serverThreadSession(
  bot: Bot,
  conversation: LinkConversation
): Promise<string | null> {
  const store = useAppStore.getState()
  await store.fetchFolderWorkspaces({
    runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot))
  })
  const home = selectFolderWorkspaces(useAppStore.getState()).find((workspace) =>
    isHome(workspace, [bot])
  )
  const link = home?.externalConversations?.find(
    (entry) => entry.source === conversation.source && entry.externalId === conversation.externalId
  )
  return link?.sessionId ?? null
}

/**
 * Opens the bot on whichever computer lists it. `conversation`: this computer had no chat for the
 * link's thread, so a server's bot opens the server's chat for it. A thread no computer has a chat
 * for (its message never arrived, or the chat is gone) only says so: its Home is a different chat.
 */
export function openBotLinkHome(
  botId: string,
  conversation: LinkConversation | null
): Promise<void> {
  if (!conversation) {
    cancelPendingBotThreadOpen()
    return resolveBotLinkHome(botId)
  }
  return runBotThreadOpen(
    JSON.stringify([botId, conversation.source, conversation.externalId]),
    (signal) =>
      withBotThreadOpenNavigation(signal, (navigate) =>
        resolveBotLinkHome(botId, { conversation, signal, navigate })
      )
  )
}

async function resolveBotLinkHome(
  botId: string,
  link?: { conversation: LinkConversation; signal: AbortSignal; navigate: BotThreadNavigate }
): Promise<void> {
  await refreshBots()
  if (link?.signal.aborted) {
    return
  }
  const resolution = resolveBotLink(botId, botLinkHostAnswers())
  switch (resolution.kind) {
    case 'open': {
      const { hostId, bot } = resolution.match
      if (!link) {
        await openBotHomeTab(bot)
        return
      }
      const { conversation, signal, navigate } = link
      const target = botTarget(bot)
      const environmentId = runtimeTargetEnvironmentId(target)
      const registration = environmentId
        ? getRuntimeEnvironmentRegistration(environmentId)
        : undefined
      const currentPairing = (): boolean =>
        !environmentId || getRuntimeEnvironmentRegistration(environmentId) === registration
      if (environmentId) {
        const connection = getRuntimeEnvironmentConnectionGeneration(environmentId)
        bindPendingBotThreadHost(
          signal,
          () =>
            currentPairing() &&
            getRuntimeEnvironmentConnectionGeneration(environmentId) === connection
        )
      }
      const sessionId =
        hostId === LOCAL_EXECUTION_HOST_ID ? null : await serverThreadSession(bot, conversation)
      if (signal.aborted || !currentPairing()) {
        return
      }
      if (!sessionId) {
        sayThreadMissing()
        return
      }
      const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
      bindPendingBotThreadChat(signal, {
        executionHostId: hostId,
        worktreeId: workspaceId,
        sessionId
      })
      // Home selects the paired workspace and starts its ordinary tab subscription.
      if (!navigate(() => openBotHome(bot))) {
        return
      }
      const current = (): boolean => {
        const { activeWorktreeId, activeWorkspaceExecutionHostId, activeView } =
          useAppStore.getState()
        return (
          !signal.aborted &&
          currentPairing() &&
          activeWorktreeId === workspaceId &&
          activeWorkspaceExecutionHostId === hostId &&
          activeView === 'terminal'
        )
      }
      await activateAiVaultStructuredSession(
        { structuredSession: { workspaceId, sessionId } },
        {
          deps: {
            ...structuredSessionOpenFeedback,
            ...pairedBotThreadOpenDeps(workspaceId, sessionId, target, signal, current, (args) =>
              navigate(() => activateStructuredAgentSessionById(args))
            )
          },
          retry: () => openBotLinkHome(botId, conversation)
        },
        target
      )
      return
    }
    case 'missing':
      // An unknown or deleted bot opens nothing, as before bare links were read.
      if (link) {
        sayThreadMissing()
      }
      return
    case 'pick':
    case 'unreachable':
    case 'update-needed':
      sayNotOpened(resolution)
  }
}

/** Why a link whose bot was found on no one computer opens nothing. */
function sayNotOpened(
  resolution: Exclude<BotLinkResolution<Bot, ExecutionHostId>, { kind: 'open' | 'missing' }>
): void {
  switch (resolution.kind) {
    case 'pick':
      // Ids are random per computer, so two that match can't be told apart from the link.
      toast.info(
        translate(
          'bots.deepLink.pick',
          'More than one computer has a bot for this link: {{hosts}}. Open it from the sidebar.',
          { hosts: hostNames(resolution.matches.map((match) => match.hostId)) }
        )
      )
      return
    case 'unreachable':
      sayUnreachable(resolution.hostIds)
      return
    case 'update-needed':
      toast.info(
        translate('bots.deepLink.updateNeeded', 'Update Orca on {{hosts}} to open this bot here.', {
          hosts: hostNames(resolution.hostIds)
        })
      )
  }
}

/** An agent's link to its tracked work: that item in its bot's Items tab, on whichever computer
 *  lists the bot. Anyone else's Orca has no such bot: only its owner can open it. */
export function openBotLinkItem(botId: string, number: number): Promise<void> {
  // A newer navigation cancels it as it does a thread link, so a late read can't pull focus back.
  return runBotThreadOpen(JSON.stringify([botId, 'item', number]), (signal) =>
    openLinkedItem(botId, number, signal)
  )
}

async function openLinkedItem(botId: string, number: number, signal: AbortSignal): Promise<void> {
  await refreshBots()
  const resolution = resolveBotLink(botId, botLinkHostAnswers())
  if (signal.aborted) {
    return
  }
  if (resolution.kind === 'missing') {
    toast.info(
      translate(
        'bots.deepLink.itemNotOwner',
        "This work is tracked in its owner's Orca. Only the agent's owner can open it."
      )
    )
    return
  }
  if (resolution.kind !== 'open') {
    sayNotOpened(resolution)
    return
  }
  const { bot } = resolution.match
  // Its home must be in the catalog before its page can open (as openBotHomeTab loads it).
  await useAppStore
    .getState()
    .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
  const outcome = await openBotItemNumber({ bot, group: false }, number, openBotHome, {
    always: bot,
    signal
  })
  sayBotItemNotOpened(outcome, bot.hostId)
}

/** Why an item link opened nothing, when it didn't. */
export function sayBotItemNotOpened(outcome: BotItemNumberOpen, hostId: ExecutionHostId): void {
  if (outcome === 'missing') {
    toast.info(translate('bots.deepLink.itemMissing', "That item isn't on this computer."))
  } else if (outcome === 'unreachable') {
    sayUnreachable([hostId])
  }
}

/** The owner's "Review in Orca": each connected computer in turn, until the one with the request's bot takes it. */
export async function openAccessRequestLink(token: string): Promise<void> {
  const outcome = await redeemOnFirstHost(readLiveBotHostIds(), (hostId) =>
    callRuntimeRpc<BotAccessRedeemOutcome>(botHostTarget(hostId), 'bots.access.redeem', {
      token
    }).catch((): BotAccessRedeemOutcome => ({ kind: 'failed' }))
  )
  if (outcome.kind === 'redeemed') {
    reviewAccessRequest({ ...outcome.request, hostId: outcome.hostId })
    return
  }
  if (outcome.kind === 'not-here') {
    const notHere = resolveAccessRequestNotHere(botLinkHostAnswers())
    if (notHere.kind === 'unreachable') {
      sayUnreachable(notHere.hostIds)
      return
    }
  }
  toast.error(
    outcome.kind === 'not-owner'
      ? translate('bots.accessRequest.notOwner', BOT_ACCESS_LINK_COPY.notOwner)
      : outcome.kind === 'expired'
        ? translate('bots.accessRequest.expired', BOT_ACCESS_LINK_COPY.expired)
        : outcome.kind === 'not-here'
          ? translate('bots.accessRequest.notHere', BOT_ACCESS_LINK_COPY.notHere)
          : translate('bots.accessRequest.failed', BOT_ACCESS_LINK_COPY.failed)
  )
}
