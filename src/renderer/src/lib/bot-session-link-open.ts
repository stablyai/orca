import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { structuredSessionOpenFailure } from '../../../shared/agent-session/view/open-structured-agent-session'
import type { Bot } from '../../../shared/bot-types'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { OrchestrationPartyLocationResult } from '../../../shared/orchestration/orchestration-caller-status'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  openDesktopStructuredSession,
  structuredSessionOpenFeedback
} from './agent-session/open/activate-ai-vault-structured-session'
import { showChatOpenUnavailable } from './agent-session/open/chat-open-failure-toast'
import {
  bindPendingBotThreadChat,
  bindPendingBotThreadHost,
  runBotThreadOpen
} from './agent-session/open/bot-thread-open-lifecycle'
import { withBotThreadOpenNavigation } from './agent-session/open/bot-thread-open-navigation'
import {
  pairedBotThreadOpenDeps,
  type StructuredSessionOpenAdapterDeps
} from './agent-session/open/open-existing-structured-session'
import {
  callStructuredSessionParty,
  withStructuredSessionRestoreTimeout
} from './agent-session/open/structured-session-restore'
import { activateStructuredAgentSessionById } from './agent-session/structured-agent-session-tab-activation'
import { openBotHomeTab } from './bot-catalog'
import { botTarget, callBotRpc } from './bot-hosts'
import {
  resolveBotForDeepLink,
  sayBotHostUnreachable,
  sayBotHostUpdateNeeded
} from './bot-link-open'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'

export type LocatedBotSessionOwnership =
  | { kind: 'owned'; workspaceId: string; sessionId: string }
  | { kind: 'not-owned' }
  | { kind: 'missing' }

type BotSessionVerification =
  | LocatedBotSessionOwnership
  | { kind: 'unreachable' }
  | { kind: 'unsupported' }

/** Verifies a host-located session belongs to this bot's home folder workspace, never another bot or worktree. */
export function classifyLocatedBotSession(
  bot: Pick<Bot, 'folderWorkspaceId'>,
  located: OrchestrationPartyLocationResult
): LocatedBotSessionOwnership {
  if (!located.location) {
    return { kind: 'missing' }
  }
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  if (
    located.location.kind !== 'chat' ||
    located.location.worktreeId !== workspaceId ||
    !isOrcaSessionId(located.location.sessionId)
  ) {
    return { kind: 'not-owned' }
  }
  return { kind: 'owned', workspaceId, sessionId: located.location.sessionId }
}

async function verifyBotSessionOnHost(
  bot: Pick<Bot, 'folderWorkspaceId'>,
  sessionId: string,
  target: RuntimeClientTarget,
  signal: AbortSignal
): Promise<BotSessionVerification> {
  if (!isOrcaSessionId(sessionId)) {
    return { kind: 'missing' }
  }
  try {
    const located = await withStructuredSessionRestoreTimeout(
      callStructuredSessionParty(
        target,
        'orchestration.partyLocation',
        formatOrcaSessionAddress(sessionId),
        [],
        { beforeSend: () => throwIfSignalAborted(signal) }
      ),
      { signal }
    )
    return classifyLocatedBotSession(bot, located)
  } catch (error) {
    const failure = structuredSessionOpenFailure(error)
    return failure.reason === 'unsupported' ? { kind: 'unsupported' } : { kind: 'unreachable' }
  }
}

async function fallbackToBotHome(bot: Bot): Promise<void> {
  const opened = await openBotHomeTab(bot)
  if (opened) {
    toast.info(
      translate(
        'bots.deepLink.sessionFallback',
        "Couldn't find that chat for this bot. Opened Home instead."
      )
    )
    return
  }
  toast.info(translate('bots.deepLink.sessionUnavailable', "Couldn't find that chat for this bot."))
}

function guardBotSessionOpenDeps(
  baseDeps: StructuredSessionOpenAdapterDeps,
  workspaceId: string,
  target: RuntimeClientTarget,
  signal: AbortSignal
): StructuredSessionOpenAdapterDeps {
  return {
    ...baseDeps,
    locate: async (address, messageIds) => {
      const located = baseDeps.locate
        ? await baseDeps.locate(address, messageIds)
        : await withStructuredSessionRestoreTimeout(
            callStructuredSessionParty(target, 'orchestration.partyLocation', address, messageIds, {
              beforeSend: () => throwIfSignalAborted(signal)
            }),
            { signal }
          )
      if (
        'location' in located &&
        located.location &&
        (located.location.kind !== 'chat' || located.location.worktreeId !== workspaceId)
      ) {
        return { location: null, lost: 'chat' as const }
      }
      return located
    },
    reveal: async (revealTarget) => {
      const revealed = await baseDeps.reveal(revealTarget)
      if (
        typeof revealed === 'object' &&
        'worktreeId' in revealed &&
        revealed.worktreeId !== workspaceId
      ) {
        return 'gone' as const
      }
      return revealed
    }
  }
}

/**
 * Opens a native bot chat (`orca://bot/<botId>?session=<sessionId>`) across local and paired
 * remote hosts after proving the session exists and belongs to `botId`. Falls back to Home with
 * a brief notice when the session is missing or belongs to another bot/workspace.
 */
export function openBotLinkSession(botId: string, sessionId: string): Promise<void> {
  return runBotThreadOpen(JSON.stringify([botId, 'session', sessionId]), (signal) =>
    withBotThreadOpenNavigation(signal, async (navigate) => {
      const match = await resolveBotForDeepLink(botId, {
        signal,
        onMissing: () =>
          toast.info(
            translate('bots.deepLink.sessionUnavailable', "Couldn't find that chat for this bot.")
          )
      })
      if (!match || signal.aborted) {
        return
      }
      const { hostId, bot } = match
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
      const ownership = await verifyBotSessionOnHost(bot, sessionId, target, signal)
      if (signal.aborted || !currentPairing()) {
        return
      }
      if (ownership.kind === 'unreachable') {
        sayBotHostUnreachable([hostId])
        return
      }
      if (ownership.kind === 'unsupported') {
        sayBotHostUpdateNeeded([hostId])
        return
      }
      if (ownership.kind === 'missing' || ownership.kind === 'not-owned') {
        await fallbackToBotHome(bot)
        return
      }
      const { workspaceId, sessionId: resolvedSessionId } = ownership
      bindPendingBotThreadChat(signal, {
        executionHostId: hostId,
        worktreeId: workspaceId,
        sessionId: resolvedSessionId
      })
      try {
        await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: environmentId })
      } catch {
        /* A cached Home folder workspace can still open when a refresh fails. */
      }
      if (signal.aborted || !currentPairing()) {
        return
      }
      const homeOutcome = navigate(() =>
        activateAndRevealFolderWorkspaceWithOutcome(bot.folderWorkspaceId, {
          executionHostId: hostId,
          revealInSidebar: false,
          providesInitialSurface: true
        })
      )
      if (!('opened' in homeOutcome)) {
        if (!homeOutcome.refused.failureNotified) {
          showChatOpenUnavailable({
            message: translate('bots.chatOpen.homeDidNotLoad', "Bot's Home didn't load."),
            retry: () => void openBotLinkSession(botId, sessionId)
          })
        }
        return
      }
      const current = (): boolean => {
        const { activeWorktreeId, activeWorkspaceExecutionHostId, activeView } =
          useAppStore.getState()
        return (
          !signal.aborted &&
          currentPairing() &&
          activeWorktreeId === workspaceId &&
          (activeWorkspaceExecutionHostId === hostId ||
            (hostId === LOCAL_EXECUTION_HOST_ID && activeWorkspaceExecutionHostId === null)) &&
          activeView === 'terminal'
        )
      }
      const baseDeps = pairedBotThreadOpenDeps(
        workspaceId,
        resolvedSessionId,
        target,
        signal,
        current,
        (args) => navigate(() => activateStructuredAgentSessionById(args))
      )
      const guardedDeps = guardBotSessionOpenDeps(baseDeps, workspaceId, target, signal)
      const result = await openDesktopStructuredSession(
        {
          kind: 'history',
          structuredSession: { workspaceId, sessionId: resolvedSessionId }
        },
        {
          target,
          deps: {
            ...structuredSessionOpenFeedback,
            ...guardedDeps,
            gone: () => {}
          },
          retry: () => openBotLinkSession(botId, sessionId)
        }
      )
      if (result.kind === 'opened') {
        void callBotRpc(bot, 'bots.chats.seen', {
          sessionIds: [...new Set([sessionId, result.target.sessionId])]
        }).catch(() => undefined)
      } else if (
        result.kind === 'failed' &&
        result.failure.reason === 'gone' &&
        !signal.aborted &&
        currentPairing()
      ) {
        await fallbackToBotHome(bot)
      }
    })
  )
}
