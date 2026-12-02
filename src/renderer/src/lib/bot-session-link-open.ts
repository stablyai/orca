import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenResult
} from '../../../shared/agent-session/view/open-structured-agent-session'
import type { Bot } from '../../../shared/bot-types'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { OrchestrationPartyLocationResult } from '../../../shared/orchestration/orchestration-caller-status'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { openDesktopStructuredSession } from './agent-session/open/activate-ai-vault-structured-session'
import { showChatOpenUnavailable } from './agent-session/open/chat-open-failure-toast'
import {
  bindPendingBotThreadChat,
  bindPendingBotThreadHost,
  botThreadOpenRevision,
  runBotThreadOpen
} from './agent-session/open/bot-thread-open-lifecycle'
import {
  withBotThreadOpenNavigation,
  type BotThreadNavigate
} from './agent-session/open/bot-thread-open-navigation'
import {
  pairedBotThreadOpenDeps,
  type StructuredSessionOpenAdapterDeps
} from './agent-session/open/open-existing-structured-session'
import {
  callStructuredSessionParty,
  withStructuredSessionRestoreTimeout
} from './agent-session/open/structured-session-restore'
import {
  activateStructuredAgentSessionById,
  activateStructuredAgentSessionTabOnOwner
} from './agent-session/structured-agent-session-tab-activation'
import { openBotChat, openBotHome } from './bot-catalog'
import { botTarget, callBotRpc } from './bot-hosts'
import {
  resolveBotForDeepLink,
  sayBotHostUnreachable,
  sayBotHostUpdateNeeded
} from './bot-link-open'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'

type SessionVerification =
  | { kind: 'owned'; workspaceId: string; sessionId: string }
  | { kind: 'missing' | 'not-owned' | 'unreachable' | 'unsupported' }

function locateOnHost(
  target: RuntimeClientTarget,
  address: string,
  messageIds: readonly string[],
  signal: AbortSignal
): Promise<OrchestrationPartyLocationResult> {
  return withStructuredSessionRestoreTimeout(
    callStructuredSessionParty(target, 'orchestration.partyLocation', address, messageIds, {
      beforeSend: () => throwIfSignalAborted(signal)
    }),
    { signal }
  )
}

async function verifyBotSessionOnHost(
  bot: Pick<Bot, 'folderWorkspaceId'>,
  sessionId: string,
  target: RuntimeClientTarget,
  signal: AbortSignal
): Promise<SessionVerification> {
  if (!isOrcaSessionId(sessionId)) {
    return { kind: 'missing' }
  }
  try {
    const { location } = await locateOnHost(target, formatOrcaSessionAddress(sessionId), [], signal)
    if (!location) {
      return { kind: 'missing' }
    }
    const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
    return location.kind !== 'chat' ||
      location.worktreeId !== workspaceId ||
      !isOrcaSessionId(location.sessionId)
      ? { kind: 'not-owned' }
      : { kind: 'owned', workspaceId, sessionId: location.sessionId }
  } catch (error) {
    return structuredSessionOpenFailure(error).reason === 'unsupported'
      ? { kind: 'unsupported' }
      : { kind: 'unreachable' }
  }
}

async function fallbackToBotHome(
  bot: Bot,
  isCurrent: () => boolean,
  navigate: BotThreadNavigate,
  reason: 'missing' | 'open-failed',
  quietIfUnavailable = false
): Promise<void> {
  const chatSessionId = await openBotChat(bot).catch(() => null)
  if (!isCurrent()) {
    return
  }
  try {
    await useAppStore
      .getState()
      .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
  } catch {
    /* A cached Home folder can still restore its initial surface if the host dropped. */
  }
  if (!isCurrent()) {
    return
  }
  const opened = navigate(() => openBotHome(bot))
  if (opened && chatSessionId) {
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    if (
      !navigate(() => activateStructuredAgentSessionById({ worktreeId, sessionId: chatSessionId }))
    ) {
      activateStructuredAgentSessionTabOnOwner(worktreeId, chatSessionId)
    }
  }
  if (!isCurrent() || (!opened && quietIfUnavailable)) {
    return
  }
  toast.info(fallbackNotice(reason, opened))
}

function fallbackNotice(reason: 'missing' | 'open-failed', opened: boolean): string {
  if (reason === 'missing') {
    return opened
      ? translate(
          'bots.deepLink.sessionFallback',
          "Couldn't find that chat for this bot. Opened Home instead."
        )
      : translate('bots.deepLink.sessionUnavailable', "Couldn't find that chat for this bot.")
  }
  return opened
    ? translate(
        'bots.deepLink.sessionOpenFallback',
        "Couldn't open that chat. Opened Home instead."
      )
    : translate('bots.deepLink.sessionOpenFailed', "Couldn't open that chat.")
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
        : await locateOnHost(target, address, messageIds, signal)
      return 'location' in located &&
        located.location &&
        (located.location.kind !== 'chat' || located.location.worktreeId !== workspaceId)
        ? { location: null, lost: 'chat' as const }
        : located
    },
    reveal: async (revealTarget) => {
      const revealed = await baseDeps.reveal(revealTarget)
      return typeof revealed === 'object' &&
        'worktreeId' in revealed &&
        revealed.worktreeId !== workspaceId
        ? ('gone' as const)
        : revealed
    }
  }
}

/**
 * Opens a native bot chat (`orca://bot/<botId>?session=<sessionId>`) across local and paired
 * remote hosts after verifying ownership, falling back cleanly to Home on missing or failed opens.
 */
export function openBotLinkSession(botId: string, sessionId: string): Promise<void> {
  return runBotThreadOpen(JSON.stringify([botId, 'session', sessionId]), (signal) =>
    withBotThreadOpenNavigation(signal, async (navigate) => {
      const revision = botThreadOpenRevision()
      const match = await resolveBotForDeepLink(botId, {
        signal,
        onMissing: () =>
          toast.info(
            translate('bots.deepLink.sessionUnavailable', "Couldn't find that chat for this bot.")
          )
      })
      if (!match || signal.aborted || botThreadOpenRevision() !== revision) {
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
      const isCurrent = (): boolean =>
        !signal.aborted && botThreadOpenRevision() === revision && currentPairing()
      if (environmentId) {
        const connection = getRuntimeEnvironmentConnectionGeneration(environmentId)
        bindPendingBotThreadHost(
          signal,
          () =>
            isCurrent() && getRuntimeEnvironmentConnectionGeneration(environmentId) === connection
        )
      }
      const ownership = await verifyBotSessionOnHost(bot, sessionId, target, signal)
      if (!isCurrent()) {
        return
      }
      if (ownership.kind !== 'owned') {
        if (ownership.kind === 'unreachable') {
          sayBotHostUnreachable([hostId])
        } else if (ownership.kind === 'unsupported') {
          sayBotHostUpdateNeeded([hostId])
        } else {
          await fallbackToBotHome(bot, isCurrent, navigate, 'missing')
        }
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
      if (!isCurrent()) {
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
          isCurrent() &&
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
      const noop = (): void => {}
      const result: StructuredSessionOpenResult = await openDesktopStructuredSession(
        { kind: 'history', structuredSession: { workspaceId, sessionId: resolvedSessionId } },
        {
          target,
          deps: { ...guardedDeps, unavailable: noop, gone: noop, hostCannotOpen: noop },
          retry: () => openBotLinkSession(botId, sessionId)
        }
      ).catch(() => ({
        kind: 'failed' as const,
        failure: { reason: 'unknown' as const, beforeEffects: false }
      }))
      if (!current() || result.kind === 'superseded') {
        return
      }
      if (result.kind === 'opened') {
        void callBotRpc(bot, 'bots.chats.seen', {
          sessionIds: [...new Set([sessionId, result.target.sessionId])]
        }).catch(() => undefined)
        return
      }
      await fallbackToBotHome(
        bot,
        current,
        navigate,
        result.kind === 'failed' && result.failure.reason === 'gone' ? 'missing' : 'open-failed',
        result.kind === 'failed' && result.failure.reason === 'workspace-missing'
      )
    })
  )
}
