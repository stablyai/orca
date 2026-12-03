import { openDesktopStructuredSessionInteraction } from './open-existing-structured-session'
import type { StructuredSessionOpenAdapterDeps } from './open-existing-structured-session'
import { showAgentPaneUnavailable } from '@/components/terminal-pane/agent-status/stale-agent-row'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { activateAndRevealWorktree } from '../../workspace/activation/worktree-activation'
import { activateWslMovedWorkspace } from '../../workspace/activation/wsl-moved-chat-activation'
import { useAppStore } from '@/store/index'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../workspace/ownership/worktree-runtime-owner'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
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
import { openBotGroupMemberRoom } from './open-bot-group-member-room'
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
    retry: () => Promise<unknown>
    requireBotGroupRoom?: boolean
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
      const room = await openBotGroupMemberRoom(session, host, {
        current: () => current() && options?.deps?.current?.() !== false,
        feedback: options?.deps ?? structuredSessionOpenFeedback,
        requireRoom: options?.requireBotGroupRoom,
        retry
      })
      if (room !== 'missing') {
        return room === 'handled'
      }
    }
    const result = await openDesktopStructuredSessionWhileCurrent(
      source,
      { target: owner, deps: options?.deps, retry },
      current
    )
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
  const result = await openDesktopStructuredSessionInteraction(source, {
    target,
    deps,
    current,
    locate,
    present: (answer, owner) => {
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

/** The host an open targets, so its same-id workspace is selected, never a twin on another host. */
function openingPairedHostId(
  source: StructuredSessionOpenSource,
  host: RuntimeClientTarget | undefined
): ExecutionHostId | null {
  if (host) {
    return host.kind === 'environment'
      ? toRuntimeExecutionHostId(host.environmentId)
      : LOCAL_EXECUTION_HOST_ID
  }
  const workspace =
    source.kind === 'history'
      ? source.structuredSession.workspaceId
      : source.kind === 'notification'
        ? source.worktreeId
        : null
  const environmentId = workspace
    ? runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), workspace)
    : null
  return environmentId ? toRuntimeExecutionHostId(environmentId) : null
}

/** Whether the selection shows another host's copy; a local open only moves off a paired twin. */
function selectsOtherHost(
  selected: ExecutionHostId | null,
  wanted: ExecutionHostId | null,
  workspace: string
): boolean {
  if (wanted === null) {
    return false
  }
  if (wanted === LOCAL_EXECUTION_HOST_ID) {
    return parseExecutionHostId(selected)?.kind === 'runtime'
  }
  if (selected !== null) {
    return selected !== wanted
  }
  // An unstamped selection still names the wanted host when only that host has this workspace.
  const owner = runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), workspace)
  return !owner || toRuntimeExecutionHostId(owner) !== wanted
}

function presentDesktopStructuredSession(
  result: StructuredSessionOpenResult,
  source: StructuredSessionOpenSource,
  deps: StructuredSessionOpenFeedback,
  pairedHostId: ExecutionHostId | null,
  opening: { owner: RuntimeClientTarget; retry?: () => Promise<unknown> }
): void {
  if (result.kind === 'opened') {
    const workspace = result.target.worktreeId
    const { activeWorktreeId, activeView, activeWorkspaceExecutionHostId } = useAppStore.getState()
    // Settings or another page may cover the chat's own workspace; its tab is selected but not shown.
    // A same-id twin on another host can be selected while the chat lives on this one.
    const otherHostSelected = selectsOtherHost(
      activeWorkspaceExecutionHostId,
      pairedHostId,
      workspace
    )
    const onPairedHost = pairedHostId !== null && pairedHostId !== LOCAL_EXECUTION_HOST_ID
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
