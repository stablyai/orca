// "Open in Orca" and "Review in Orca" across this computer and every paired server, as the phone resolves them.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_ACCESS_LINK_COPY } from '../../../../shared/bots/access/bot-access-link-copy'
import {
  redeemOnFirstHost,
  resolveAccessRequestNotHere,
  resolveBotLink,
  type BotLinkHostAnswer,
  type BotLinkResolution
} from '../../../../shared/bots/links/bot-link-resolution'
import { openBotItemNumber, runBotItemLinkOpen } from '@/components/bots/items/bot-item-open'
import type { BotAccessRedeemOutcome } from '../../../../shared/connector-bot-access-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { reviewAccessRequest } from '@/lib/bot-access-requests'
import {
  readBotHostIds,
  readBotHostState,
  readHostBots,
  readLiveBotHostIds,
  readUpdateNeededBotHosts
} from '@/lib/bot-catalog-snapshot'
import { openBotHome, openBotHomeTab, refreshBots } from '@/lib/bot-catalog'
import { botHostTarget, botTarget } from '@/lib/bot-hosts'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { pairedBotThreadOpenDeps } from '@/lib/agent-session/open/open-existing-structured-session'
import { activateStructuredAgentSessionById } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { isHome } from '../../../../shared/bots/workspaces/bot-homes'
import type { BotDeepLink } from '../../../../shared/bot-deep-link'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  bindPendingBotThreadChat,
  bindPendingBotThreadHost,
  cancelPendingBotThreadOpen,
  runBotThreadOpen
} from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  withBotThreadOpenNavigation,
  type BotThreadNavigate
} from '@/lib/agent-session/open/bot-thread-open-navigation'

import {
  logBotDeepLinkOutcome,
  sayBotItemNotOpened,
  sayNotOpened,
  sayThreadMissing,
  sayUnreachable,
  type BotDeepLinkOutcomeLog
} from '@/lib/bot-link-open-feedback'

type LinkConversation = NonNullable<BotDeepLink['conversation']>

/** `known`: the bot the link means, when the caller placed it on one host; ids can repeat across hosts. */
async function resolveBotLinkCachedOrRefresh(
  botId: string,
  signal?: AbortSignal,
  known?: Bot
): Promise<BotLinkResolution<Bot, ExecutionHostId> | null> {
  if (known?.id === botId) {
    return { kind: 'open', match: { hostId: known.hostId, bot: known } }
  }
  const cached = resolveBotLink(botId, botLinkHostAnswers())
  if (cached.kind === 'open') {
    return cached
  }
  await refreshBots()
  return signal?.aborted ? null : resolveBotLink(botId, botLinkHostAnswers())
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

export const fetchBotHomeFolders = (bot: Bot): Promise<void> =>
  useAppStore
    .getState()
    .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })

/** The chat a server bot's home linked to the thread, read fresh from the server's folders. */
async function serverThreadSession(
  bot: Bot,
  conversation: LinkConversation
): Promise<string | null> {
  await fetchBotHomeFolders(bot)
  const home = selectFolderWorkspaces(useAppStore.getState()).find((w) => isHome(w, [bot]))
  return (
    home?.externalConversations?.find(
      (entry) =>
        entry.source === conversation.source && entry.externalId === conversation.externalId
    )?.sessionId ?? null
  )
}

/**
 * Opens the bot on whichever computer lists it. `conversation`: this computer had no chat for the
 * link's thread, so a server's bot opens the server's chat for it. A thread no computer has a chat
 * for (its message never arrived, or the chat is gone) only says so: its Home is a different chat.
 */
export function openBotLinkHome(
  botId: string,
  conversation: LinkConversation | null,
  known?: Bot
): Promise<void> {
  const run = (link?: Parameters<typeof resolveBotLinkHome>[1]): Promise<void> =>
    resolveBotLinkHome(botId, link, known).then(
      (outcome) => logBotDeepLinkOutcome('home', outcome, { botId }),
      (error: unknown) => logBotDeepLinkOutcome('home', 'failed', { botId }, error)
    )
  if (!conversation) {
    cancelPendingBotThreadOpen()
    return run()
  }
  return runBotThreadOpen(
    JSON.stringify([botId, conversation.source, conversation.externalId]),
    (signal) =>
      withBotThreadOpenNavigation(signal, (navigate) => run({ conversation, signal, navigate })),
    { supersede: true }
  )
}

async function resolveBotLinkHome(
  botId: string,
  link?: { conversation: LinkConversation; signal: AbortSignal; navigate: BotThreadNavigate },
  known?: Bot
): Promise<BotDeepLinkOutcomeLog | null> {
  const resolution = await resolveBotLinkCachedOrRefresh(botId, link?.signal, known)
  if (!resolution || link?.signal.aborted) {
    return 'cancelled'
  }
  switch (resolution.kind) {
    case 'open': {
      const { hostId, bot } = resolution.match
      if (!link) {
        return (await openBotHomeTab(bot)) ? 'opened' : 'failed'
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
        return 'cancelled'
      }
      if (!sessionId) {
        sayThreadMissing()
        return 'missing'
      }
      if (
        routeBotOpen(bot, { kind: 'chat', sessionId }, (ok) =>
          logBotDeepLinkOutcome('home', ok ? 'routed' : 'failed', { botId })
        )
      ) {
        return null
      }
      const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
      bindPendingBotThreadChat(signal, {
        executionHostId: hostId,
        worktreeId: workspaceId,
        sessionId
      })
      // Home selects the paired workspace and starts its ordinary tab subscription.
      if (!navigate(() => openBotHome(bot))) {
        return signal.aborted ? 'cancelled' : 'failed'
      }
      const current = (): boolean => {
        const s = useAppStore.getState()
        return (
          !signal.aborted &&
          currentPairing() &&
          s.activeWorktreeId === workspaceId &&
          s.activeWorkspaceExecutionHostId === hostId &&
          s.activeView === 'terminal'
        )
      }
      const opened = await activateAiVaultStructuredSession(
        { structuredSession: { workspaceId, sessionId } },
        {
          deps: {
            ...structuredSessionOpenFeedback,
            ...pairedBotThreadOpenDeps(workspaceId, sessionId, target, signal, current, (args) =>
              navigate(() => activateStructuredAgentSessionById(args))
            )
          },
          retry: () => openBotLinkHome(botId, conversation, known)
        },
        target
      )
      return signal.aborted ? 'cancelled' : opened ? 'opened' : 'failed'
    }
    case 'missing':
      // An unknown or deleted bot opens nothing, as before bare links were read.
      if (link) {
        sayThreadMissing()
      }
      return 'missing'
    case 'pick':
    case 'unreachable':
    case 'update-needed':
      sayNotOpened(resolution)
      return 'failed'
  }
}

/** An agent's link to its tracked work: that item in its bot's Items tab, on whichever computer
 *  lists the bot. Anyone else's Orca has no such bot: only its owner can open it. */
export function openBotLinkItem(botId: string, number: number, known?: Bot): Promise<void> {
  const log = (outcome: BotDeepLinkOutcomeLog, error?: unknown): void =>
    logBotDeepLinkOutcome('bot-item', outcome, { botId, botItem: number }, error)
  return runBotItemLinkOpen(
    [botId, 'item', number],
    async (signal, openPage) => {
      const resolution = await resolveBotLinkCachedOrRefresh(botId, signal, known)
      if (!resolution || signal.aborted) {
        return log('cancelled')
      }
      if (resolution.kind === 'missing') {
        toast.info(
          translate(
            'bots.deepLink.itemNotOwner',
            "This work is tracked in its owner's Orca. Only the agent's owner can open it."
          )
        )
        return log('missing')
      }
      if (resolution.kind !== 'open') {
        sayNotOpened(resolution)
        return log('failed')
      }
      const { bot } = resolution.match
      if (
        routeBotOpen(bot, { kind: 'itemNumber', number }, (ok) => log(ok ? 'routed' : 'failed'))
      ) {
        return
      }
      await fetchBotHomeFolders(bot)
      if (signal.aborted) {
        return log('cancelled')
      }
      const outcome = await openBotItemNumber({ bot, group: false }, number, openPage, {
        always: bot,
        signal
      })
      sayBotItemNotOpened(outcome, bot.hostId)
      log(outcome === 'unreachable' ? 'failed' : outcome)
    },
    { supersede: true }
  ).catch((error: unknown) => log('failed', error))
}

/** The owner's "Review in Orca": each connected computer in turn, until the one with the request's bot takes it. */
export async function openAccessRequestLink(token: string): Promise<void> {
  const outcome = await redeemOnFirstHost(
    readLiveBotHostIds(),
    (hostId): Promise<BotAccessRedeemOutcome> =>
      callRuntimeRpc(botHostTarget(hostId), 'bots.access.redeem', {
        token
      }).catch((): BotAccessRedeemOutcome => ({ kind: 'failed' }))
  )
  if (outcome.kind === 'redeemed') {
    return reviewAccessRequest({ ...outcome.request, hostId: outcome.hostId })
  }
  if (outcome.kind === 'not-here') {
    const notHere = resolveAccessRequestNotHere(botLinkHostAnswers())
    if (notHere.kind === 'unreachable') {
      return sayUnreachable(notHere.hostIds)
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
