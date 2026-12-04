import { openDesktopStructuredSessionInteraction } from './open-existing-structured-session'
import type { StructuredSessionOpenAdapterDeps } from './open-existing-structured-session'
import { showAgentPaneUnavailable } from '@/components/terminal-pane/agent-status/stale-agent-row'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { activateAndRevealWorktree } from '../../workspace/activation/worktree-activation'
import { findStructuredAgentSessionTab } from '../structured-agent-session-tab-activation'
import { resolveLocalStructuredSessionCatalogWorktreeId } from '@/runtime/local-structured-session-tabs-sync/local-structured-session-worktree-alias'
import { activateWslMovedWorkspace } from '../../workspace/activation/wsl-moved-chat-activation'
import { useAppStore } from '@/store/index'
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
import { openOnPairedServer, pairedServerToAsk } from './paired-server-open'
import { openingSessionId } from './structured-session-restore'
import { cancelPendingBotThreadOpen } from './bot-thread-open-lifecycle'
import { historyChatOpenKey, watchChatOpenIntent } from './chat-open-intent'
import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'
import {
  openBotGroupMemberRoom,
  openLocatedBotGroupMemberRoom,
  type LocatedBotGroupMember
} from './open-bot-group-member-room'
import { openingPairedHostId, selectsOtherHost } from './structured-session-open-host'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'

type StructuredSessionActivationDeps = StructuredSessionOpenAdapterDeps &
  StructuredSessionOpenFeedback

/** `terminalGone` replaces the shared pane-unavailable notice for callers that name the agent themselves;
 *  `notLocated` the one for an agent its host answered it cannot find. */
export type StructuredSessionOpenFeedback = {
  unavailable: (agent?: string, context?: ChatOpenUnavailable) => void
  gone: (agent?: string) => void
  hostCannotOpen: (agent?: string) => void
  terminalGone?: () => void
  notLocated?: (agent?: string) => void
}

/** The open remedies' words, so labelled opens (the orchestration panel) say the same thing. */
export const structuredSessionOpenFeedbackText = {
  gone: () =>
    translate(
      'auto.lib.activateAiVaultStructuredSession.gone',
      'This chat is no longer on this host, so it cannot be reopened here.'
    ),
  hostCannotOpen: () =>
    translate(
      'auto.lib.activateAiVaultStructuredSession.hostCannotOpen',
      "This chat can't be reopened until Orca is updated."
    ),
  notLocated: (agent?: string) =>
    agent
      ? translate(
          'auto.lib.activateAiVaultStructuredSession.notLocatedNamed',
          "Orca can't find where {{agent}} is running, so it can't open it.",
          { agent }
        )
      : translate(
          'auto.lib.activateAiVaultStructuredSession.notLocated',
          "Orca can't find where this agent is running, so it can't open it."
        )
}

export const structuredSessionOpenFeedback: StructuredSessionOpenFeedback = {
  unavailable: (agent, context) => showChatOpenUnavailable(context, agent),
  gone: () => toast.error(structuredSessionOpenFeedbackText.gone()),
  hostCannotOpen: () => toast.error(structuredSessionOpenFeedbackText.hostCannotOpen())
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
    onSuperseded?: () => void
  },
  target?: RuntimeClientTarget
): Promise<boolean> {
  if (!session.structuredSession) {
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
  const current = () => !intent.moved()
  try {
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
    return result.kind !== 'superseded'
  } finally {
    intent.stop()
  }
}

type DesktopStructuredSessionOpenOptions = {
  target?: RuntimeClientTarget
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
  const { target, deps, locate, feedback, retry } = options
  // Read when the open starts: the selection may move before it settles.
  const pairedHostId = openingPairedHostId(source, target)
  const retryOpen = retry === 'open' ? () => openDesktopStructuredSession(source, options) : retry
  let pairedServer: string | undefined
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
      pairedServer = pairedServerToAsk(answer, owner)
      if (!pairedServer) {
        presentDesktopStructuredSession(
          answer,
          source,
          feedback ?? deps ?? structuredSessionOpenFeedback,
          pairedHostId,
          { owner, retry: retryOpen }
        )
      }
    }
  })
  if (groupMember) {
    return openLocatedBotGroupMemberRoom(
      groupMember,
      source.kind === 'sender' ? source.displayName : source.agent,
      {
        current: () => current() && deps?.current?.() !== false,
        feedback: feedback ?? deps ?? structuredSessionOpenFeedback,
        retry: retryOpen ?? (() => openDesktopStructuredSession(source, options)),
        signal: deps?.signal
      }
    )
  }
  if (!pairedServer || !current()) {
    return pairedServer ? { kind: 'superseded' } : result
  }
  // This computer started it on a paired server, which alone knows where it runs: ask there, as
  // `worker-show --environment` does.
  const agent = source.kind === 'sender' ? source.displayName : source.agent
  const base = feedback ?? deps ?? structuredSessionOpenFeedback
  return openOnPairedServer(pairedServer, agent, base, (host, onServer) =>
    openDesktopStructuredSessionWhileCurrent(
      source,
      { ...options, locate: undefined, target: host, feedback: onServer },
      current
    )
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
    const onPairedHost = pairedHostId !== null && pairedHostId !== LOCAL_EXECUTION_HOST_ID
    const state = useAppStore.getState()
    const activatedTab = findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
      workspaceId: result.target.worktreeId,
      sessionId: result.target.sessionId,
      target: opening.owner
    })
    const workspace =
      activatedTab?.worktreeId ??
      (onPairedHost
        ? result.target.worktreeId
        : resolveLocalStructuredSessionCatalogWorktreeId(state, result.target.worktreeId))
    const { activeWorktreeId, activeView, activeWorkspaceExecutionHostId } = state
    // Settings or another page may cover the chat's own workspace; its tab is selected but not shown.
    // A same-id twin on another host can be selected while the chat lives on this one.
    const otherHostSelected = selectsOtherHost(
      activeWorkspaceExecutionHostId,
      pairedHostId,
      workspace
    )
    if (
      (activeWorktreeId !== workspace || activeView !== 'terminal' || otherHostSelected) &&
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
    } else if (result.failure.reason === 'gone') {
      if (result.failure.surface === 'terminal') {
        const terminalGone = deps.terminalGone ?? showAgentPaneUnavailable
        terminalGone()
      } else {
        deps.gone(agent)
      }
    } else if (result.failure.reason === 'unsupported') {
      deps.hostCannotOpen(agent)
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
