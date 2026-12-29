import type { SleepingAgentWakeRequest } from '../../../shared/workspace/lifecycle/workspace-sleep'
import type { AgentResume } from '../../runtime/agent-session/lifecycle/agent-resume-contract'
import { addFanoutListener } from '../../runtime/events/event-listener-fanout'
import { requestRendererReply } from './renderer-reply-request'
import type {
  RendererRelayWindow,
  RendererReplyEvent,
  RendererReplySource
} from './renderer-reply-source'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'

export function requestSleepingPaneWake(
  window: RendererRelayWindow,
  payload: SleepingAgentWakeRequest,
  replySource: RendererReplySource
): Promise<boolean> {
  return requestRendererReply<{ requestId: string; woke: boolean }>(window, {
    requestChannel: 'ui:resumeSleepingAgents',
    replyChannel: 'ui:resumeSleepingAgentsReply',
    replySource,
    payload,
    timeoutMs: 30_000,
    timeoutError: 'The agent could not be resumed; open its workspace to try again'
  }).then((reply) => reply.woke)
}

/** A pane's wake answers once the window has resumed it; a whole workspace's resume is only sent. */
export function resumeSleepingAgentsInWindow(
  window: RendererRelayWindow,
  send: (channel: 'ui:resumeSleepingAgents', payload: unknown) => void,
  replySource: RendererReplySource,
  worktreeId: string,
  paneKey?: string,
  prepareOnly?: boolean,
  launchToken?: string
): Promise<boolean> | void {
  return paneKey
    ? requestSleepingPaneWake(
        window,
        { worktreeId, paneKey, prepareOnly, launchToken },
        replySource
      )
    : send('ui:resumeSleepingAgents', { worktreeId })
}

export function registerSleepingMailAvailability(
  window: RendererRelayWindow,
  resume: Pick<AgentResume, 'retrySleptMailboxWakes' | 'resendSleepingMailWorktrees'>,
  replySource: RendererReplySource
): () => void {
  const webContents = window.webContents
  const targetWebContentsId = webContents.id
  const matchesWindowMainFrame = (event: RendererReplyEvent): boolean => {
    if (
      window.isDestroyed() ||
      webContents.isDestroyed() ||
      event.sender.id !== targetWebContentsId
    ) {
      return false
    }
    return !('mainFrame' in webContents) || event.senderFrame === webContents.mainFrame
  }

  const releaseSnapshot = addFanoutListener(
    replySource,
    'ui:sleepingMailSnapshot',
    (event: RendererReplyEvent) => {
      if (matchesWindowMainFrame(event)) {
        resume.resendSleepingMailWorktrees()
      }
    }
  )
  const releaseAvailability = addFanoutListener(
    replySource,
    'ui:sleepingMailAvailability',
    (event: RendererReplyEvent, paneKey: unknown, environmentId: unknown) => {
      if (matchesWindowMainFrame(event) && (paneKey === undefined || typeof paneKey === 'string')) {
        // No pane key: a runtime environment became available, so only its failed or tracked wakes retry.
        const named = typeof environmentId === 'string' && environmentId
        resume.retrySleptMailboxWakes(
          paneKey,
          paneKey === undefined && (named ? toRuntimeExecutionHostId(named) : true)
        )
      }
    }
  )
  return () => {
    releaseSnapshot()
    releaseAvailability()
  }
}
