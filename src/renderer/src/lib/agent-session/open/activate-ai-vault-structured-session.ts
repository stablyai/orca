import { openDesktopStructuredSessionInteraction } from './open-existing-structured-session'
import type { StructuredSessionOpenAdapterDeps } from './open-existing-structured-session'
import { showAgentPaneUnavailable } from '@/lib/agent-status/presentation/stale-agent-row'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { activateAndRevealWorktree } from '../../workspace/activation/worktree-activation'
import { activateWslMovedWorkspace } from '../../workspace/activation/wsl-moved-chat-activation'
import { selectWorkspaceShown } from '../../workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store/index'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  StructuredSessionOpenSource,
  StructuredSessionOpenResult,
  StructuredSessionOpenDeps
} from '../../../../../shared/agent-session/view/open-structured-agent-session'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { nativeChatRestartStillStarting } from '@/components/native-chat-recovery/offers/native-chat-restart-runtimes'
import { showChatOpenUnavailable, type ChatOpenUnavailable } from './chat-open-failure-toast'
import {
  followPairedOpenRedirect,
  selectPairedOpenRedirect,
  type PairedOpenRedirect
} from './remote-paired-server-redirect'
import { openingSessionId } from './structured-session-restore'
import { cancelPendingBotThreadOpen } from './bot-thread-open-lifecycle'
import { historyChatOpenKey, watchChatOpenIntent } from './chat-open-intent'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'
import {
  openBotGroupMemberRoom,
  openLocatedBotGroupMemberRoom,
  type LocatedBotGroupMember
} from './open-bot-group-member-room'
import { openingPairedHostId, selectsOtherHost } from './structured-session-open-host'
import { focusOpenSessionInTwinRow } from './twin-row-session-focus'
import { structuredSessionOpenFeedbackText } from './structured-session-open-feedback-text'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'

type StructuredSessionActivationDeps = StructuredSessionOpenAdapterDeps &
  StructuredSessionOpenFeedback

/** `terminalGone` replaces the shared pane-unavailable notice for callers that name the agent themselves;
 *  `notLocated` the one for an agent its host answered it cannot find. `ended` replaces every "nothing
 *  to open" answer (not found, chat removed, terminal exited) for an agent the caller knows has ended,
 *  so it can say how the agent ended instead. */
export type StructuredSessionOpenFeedback = {
  unavailable: (agent?: string, context?: ChatOpenUnavailable) => void
  gone: (agent?: string) => void
  hostCannotOpen: (agent?: string) => void
  terminalGone?: () => void
  notLocated?: (agent?: string) => void
  ended?: (agent?: string) => void
}

export const structuredSessionOpenFeedback: StructuredSessionOpenFeedback = {
  unavailable: (agent, context) => showChatOpenUnavailable(context, agent),
  gone: () => toast.error(structuredSessionOpenFeedbackText.gone()),
  hostCannotOpen: () => toast.error(structuredSessionOpenFeedbackText.hostCannotOpen())
}

function clearHiddenBotSidebarChatOnOpen(
  hostId: ExecutionHostId,
  workspaceId: string,
  sessionId: string
): void {
  const state = useAppStore.getState()
  if (state.botSidebarHiddenChats.length === 0) {
    return
  }
  const bot = readHostBots(hostId).find(
    (entry) => folderWorkspaceKey(entry.folderWorkspaceId) === workspaceId
  )
  if (bot) {
    state.setBotSidebarChatHidden(hostId, bot.id, sessionId, false)
  }
}

/** History clicks and drag payloads follow the same reveal path. */
export async function activateAiVaultStructuredSession(
  session: Pick<AiVaultSession, 'structuredSession'> & {
    agent?: string
    executionHostId?: ExecutionHostId
  },
  /** `retry`: what Retry repeats, so a caller with a prerequisite step repeats it too. */
  options?: {
    deps?: StructuredSessionActivationDeps
    feedback?: StructuredSessionOpenFeedback
    retry: () => Promise<unknown>
    current?: () => boolean
    onSuperseded?: () => void
  },
  target?: RuntimeClientTarget
): Promise<boolean> {
  if (!session.structuredSession || options?.current?.() === false) {
    return false
  }
  if (!options?.deps?.signal) {
    cancelPendingBotThreadOpen()
  }
  const owner = target ?? ipcOrRuntimeTargetForHostId(session.executionHostId) ?? undefined
  const retry =
    options?.retry ?? (() => activateAiVaultStructuredSession(session, undefined, owner))
  const source = {
    kind: 'history',
    structuredSession: session.structuredSession,
    agent: session.agent
  } as const
  const host = openingPairedHostId(source, owner) ?? LOCAL_EXECUTION_HOST_ID
  const intent = watchChatOpenIntent(
    options?.deps?.signal ? undefined : historyChatOpenKey(source, host)
  )
  const current = () => !intent.moved() && options?.current?.() !== false
  try {
    if (
      !isBotGroupMemberSession(session.structuredSession.sessionId) &&
      current() &&
      options?.deps?.current?.() !== false &&
      focusOpenSessionInTwinRow(
        session.structuredSession.workspaceId,
        session.structuredSession.sessionId,
        { host: session.executionHostId ?? host }
      )
    ) {
      clearHiddenBotSidebarChatOnOpen(
        session.executionHostId ?? host,
        session.structuredSession.workspaceId,
        session.structuredSession.sessionId
      )
      return true
    }
    if (isBotGroupMemberSession(session.structuredSession.sessionId)) {
      const outcome = await openBotGroupMemberRoom(session, host, {
        current: () => current() && options?.deps?.current?.() !== false,
        feedback: options?.feedback ?? options?.deps ?? structuredSessionOpenFeedback,
        retry,
        signal: options?.deps?.signal
      })
      if (outcome === 'superseded') {
        options?.onSuperseded?.()
      }
      return outcome === 'opened'
    }
    const result = await openDesktopStructuredSessionWhileCurrent(
      source,
      { target: owner, deps: options?.deps, feedback: options?.feedback, retry },
      current
    )
    if (result.kind === 'superseded') {
      options?.onSuperseded?.()
    }
    if (result.kind === 'opened') {
      clearHiddenBotSidebarChatOnOpen(
        session.executionHostId ?? host,
        session.structuredSession.workspaceId,
        session.structuredSession.sessionId
      )
    }
    // A failed or superseded open placed nothing, so its chat is not opened.
    return result.kind === 'opened'
  } finally {
    intent.stop()
  }
}

type DesktopStructuredSessionOpenOptions = {
  target?: RuntimeClientTarget
  pairedServer?: string
  allowPairedRedirect?: boolean
  deps?: StructuredSessionActivationDeps
  locate?: StructuredSessionOpenDeps['locate']
  feedback?: StructuredSessionOpenFeedback
  retry?: 'open' | (() => Promise<unknown>)
}

export async function openDesktopStructuredSession(
  source: StructuredSessionOpenSource,
  options: DesktopStructuredSessionOpenOptions = {}
): Promise<StructuredSessionOpenResult> {
  if (!options.deps?.signal) {
    cancelPendingBotThreadOpen()
  }
  const host = openingPairedHostId(source, options.target) ?? LOCAL_EXECUTION_HOST_ID
  const intent = watchChatOpenIntent(
    options.deps?.signal ? undefined : historyChatOpenKey(source, host)
  )
  return openDesktopStructuredSessionWhileCurrent(source, options, () => !intent.moved()).finally(
    intent.stop
  )
}

async function openDesktopStructuredSessionWhileCurrent(
  source: StructuredSessionOpenSource,
  options: DesktopStructuredSessionOpenOptions,
  current: () => boolean
): Promise<StructuredSessionOpenResult> {
  const { target, deps, locate, feedback, retry, allowPairedRedirect = true } = options
  const agent = source.kind === 'sender' ? source.displayName : source.agent
  const base = feedback ?? deps ?? structuredSessionOpenFeedback
  // Read when the open starts: the selection may move before it settles.
  const pairedHostId = openingPairedHostId(source, target)
  const retryOpen = retry === 'open' ? () => openDesktopStructuredSession(source, options) : retry
  let redirect: PairedOpenRedirect | undefined
  let groupMember: LocatedBotGroupMember | undefined
  const result = await openDesktopStructuredSessionInteraction(source, {
    target,
    deps,
    current,
    locate,
    onGroupMember: (found) => {
      groupMember = found
    },
    present: (answer, owner) => {
      if (groupMember) {
        return
      }
      redirect = allowPairedRedirect
        ? selectPairedOpenRedirect(answer, owner, options.pairedServer)
        : undefined
      if (!redirect) {
        presentDesktopStructuredSession(answer, source, base, pairedHostId, {
          owner,
          retry: retryOpen
        })
      }
    }
  })
  if (groupMember) {
    return openLocatedBotGroupMemberRoom(groupMember, agent, {
      current: () => current() && deps?.current?.() !== false,
      feedback: base,
      retry: retryOpen ?? (() => openDesktopStructuredSession(source, options)),
      signal: deps?.signal
    })
  }
  if (!redirect) {
    return result
  }
  const redirectOptions = (host: RuntimeClientTarget, onHost: StructuredSessionOpenFeedback) => ({
    ...options,
    pairedServer: undefined,
    allowPairedRedirect: false,
    locate: undefined,
    target: host,
    feedback: onHost
  })
  return followPairedOpenRedirect(
    redirect,
    agent,
    base,
    (host, onHost) =>
      openDesktopStructuredSessionWhileCurrent(source, redirectOptions(host, onHost), current),
    { current: () => current() && deps?.current?.() !== false, signal: deps?.signal }
  )
}

function presentDesktopStructuredSession(
  result: StructuredSessionOpenResult,
  source: StructuredSessionOpenSource,
  deps: StructuredSessionOpenFeedback,
  pairedHostId: ExecutionHostId | null,
  opening: { owner: RuntimeClientTarget; retry?: () => Promise<unknown> }
): void {
  if (result.kind === 'opened') {
    if (result.tab.inOwnerWindow) {
      return
    }
    const workspace = result.target.worktreeId
    const state = useAppStore.getState()
    // A same-id twin on another host can be selected while the chat lives on this one.
    const otherHostSelected = selectsOtherHost(
      state.activeWorkspaceExecutionHostId,
      pairedHostId,
      workspace
    )
    const onPairedHost = pairedHostId !== null && pairedHostId !== LOCAL_EXECUTION_HOST_ID
    if (
      (!selectWorkspaceShown(state, workspace) || otherHostSelected) &&
      // A moved WSL workspace is this machine's; it never stands in for a paired host's copy.
      (onPairedHost || !activateWslMovedWorkspace(workspace))
    ) {
      // A local open names its host only to move off a paired twin, as every other local open does.
      if (pairedHostId && (onPairedHost || otherHostSelected)) {
        activateAndRevealWorktree(workspace, { executionHostId: pairedHostId })
      } else {
        activateAndRevealWorktree(workspace)
      }
    }
  } else if (result.kind === 'failed') {
    const agent = source.kind === 'sender' ? (source.displayName ?? '') : (source.agent ?? '')
    if (result.failure.reason === 'workspace-missing') {
      toast.error(
        result.failure.workspaceKind === 'folder'
          ? translate(
              'auto.lib.activateAiVaultStructuredSession.folderWorkspaceRemoved',
              'The folder workspace was removed.'
            )
          : result.failure.workspaceKind === 'project'
            ? translate(
                'auto.lib.activateAiVaultStructuredSession.projectRemoved',
                'The project was removed from Orca.'
              )
            : translate(
                'auto.lib.activateAiVaultStructuredSession.worktreeDeleted',
                'The worktree was deleted.'
              )
      )
    } else if (
      deps.ended &&
      (result.failure.reason === 'gone' ||
        (result.failure.reason === 'unknown' && source.kind === 'sender'))
    ) {
      deps.ended(agent)
    } else if (result.failure.reason === 'gone') {
      if (result.failure.surface === 'terminal') {
        const terminalGone = deps.terminalGone ?? showAgentPaneUnavailable
        terminalGone()
      } else {
        deps.gone(agent)
      }
    } else if (result.failure.reason === 'unsupported') {
      if (result.failure.code === 'forbidden') {
        toast.error(structuredSessionOpenFeedbackText.permissionDenied())
      } else {
        deps.hostCannotOpen(agent)
      }
    } else if (result.failure.reason === 'unknown' && source.kind === 'sender') {
      // The host answered and found no chat or terminal for this agent: no session is pending.
      if (deps.notLocated) {
        deps.notLocated(agent)
      } else {
        toast.error(structuredSessionOpenFeedbackText.notLocated(agent))
      }
    } else {
      const sessionId = openingSessionId(source)
      const { code, detail } = result.failure
      const { retry } = opening
      deps.unavailable(agent, {
        starting: !!sessionId && nativeChatRestartStillStarting(opening.owner, sessionId),
        detail: detail ?? code,
        retry:
          retry &&
          (() =>
            void Promise.resolve()
              .then(retry)
              .catch(() => {}))
      })
    }
  }
}
