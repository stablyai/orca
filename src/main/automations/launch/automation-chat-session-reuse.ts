import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRunCompletionObservation } from '../observation/run-completion-watcher'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  AutomationChatLaunchRequest,
  AutomationChatAgentLaunch
} from './automation-chat-agent-launch'
import { automationRunRecency } from '../../../shared/automations/history/automation-session-reuse'
import { windowsDriveSeparatorKey } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AUTOMATION_AGENT_CALLER, automationRunOperationId } from './automation-run-operation'
import { rpcCallerOperationKey } from '../../runtime/rpc/callers/rpc-caller-identity'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { AutomationRunLaunchError } from './automation-launch'
import { automationRunAcceptedTarget } from './automation-agent-run-result'
import {
  publishChatTabInBackground,
  type ChatTabPublishing
} from '../../runtime/session-tabs/chat/background-chat-tab-publication'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'

/** How reuse treats an earlier run's chat: passes over it, fails on it or its move, or sends to it. */
export function reusableChatRecord(
  store: AgentSessionRecordStore,
  id: string,
  automation: Pick<Automation, 'agentId' | 'workspaceId'>
) {
  const selected = store.selectWritableRecord(id)
  const move = selected.kind === 'unreadable' ? store.chatMove(id) : undefined
  if (move?.state === 'locked') {
    return 'locked' as const
  }
  if ((selected.kind === 'missing' || move?.state === 'moved') && !store.readOnly) {
    return 'skip' as const
  }
  const current =
    selected.kind === 'writable' && !store.isSessionUnreadable(id)
      ? store.getConversation(id)
      : null
  if (!current) {
    return 'unavailable' as const
  }
  // Either drive-separator spelling names the same workspace.
  return current.provider !== automation.agentId ||
    !automation.workspaceId ||
    windowsDriveSeparatorKey(current.location.workspaceId) !==
      windowsDriveSeparatorKey(automation.workspaceId)
    ? ('skip' as const)
    : current
}

export async function reuseAutomationChat(
  runtime: OrcaRuntimeService,
  { automation, run, runs, gate }: AutomationChatLaunchRequest
): Promise<AutomationChatAgentLaunch | null> {
  let preparationError: { error: unknown } | undefined
  const store = await runtime.parts.host.openAgentSessionRecordStore().catch((error: unknown) => {
    preparationError = { error }
    return null
  })
  try {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  } catch (error) {
    preparationError = { error }
  }
  const host = getStructuredAgentSessionHost()
  const seen = new Set<string>()
  for (const previous of runs
    .filter((entry) => entry.automationId === automation.id && entry.id !== run.id)
    .toSorted((a, b) => automationRunRecency(b) - automationRunRecency(a))) {
    const id = previous.chatSessionId
    if (previous.sessionKind !== 'chat' || !id || seen.has(id)) {
      continue
    }
    seen.add(id)
    const target: AutomationChatAgentLaunch = {
      // The caller only attempts Chat reuse for a stable workspace.
      workspaceId: automation.workspaceId!,
      workspaceDisplayName: null,
      sessionKind: 'chat',
      chatSessionId: id,
      terminalHandle: null,
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null
    }
    try {
      if (!store) {
        throw preparationError?.error
      }
      const current = reusableChatRecord(store, id, automation)
      if (current === 'locked') {
        throw new AutomationRunLaunchError(automationRunFailure('chatMoveInProgress'))
      }
      if (current === 'skip') {
        continue
      }
      if (current === 'unavailable') {
        throw new Error('Chat record is unavailable')
      }
      if (preparationError || !host) {
        throw preparationError?.error ?? new Error('Chat host is unavailable')
      }
      const operationId = automationRunOperationId(run, 'reuse-send')
      const callerKey = rpcCallerOperationKey(AUTOMATION_AGENT_CALLER)
      gate.check()
      const sent = await host.send(
        { callerKey },
        {
          ...structuredAgentSessionMessageSendMutation({
            sessionId: id,
            clientOperationId: operationId,
            expectedRuntimeFence: current.currentFence,
            delivery: 'queue-if-active',
            body: structuredAgentSessionSendBody(automation.prompt, [])
          }),
          // Asked again once a mutation queued ahead of it lets the send run, and as it commits.
          beforeRun: gate.check,
          admitting: gate.check,
          admitted: () => gate.accept({ ...target })
        }
      )
      if (sent.ok) {
        gate.accept({ ...target })
        await openReusedAutomationChat(runtime.parts.chats, host, id)
        return target
      }
      if (
        sent.refusal.code === 'agent_session_ownership_unknown' &&
        sent.refusal.details?.reason === 'sessionNotAttached' &&
        !store.readOnly &&
        store.selectWritableRecord(id).kind === 'missing' &&
        !store.isSessionUnreadable(id) &&
        !store.getOperationRow(callerKey, operationId) &&
        (await store.readCommandReceipt({ kind: 'global' }, operationId)).verdict === 'absent'
      ) {
        return null
      }
      throw new Error('send refused')
    } catch (error) {
      gate.check()
      if (error instanceof AutomationRunLaunchError) {
        throw error
      }
      const accepted = await automationRunAcceptedTarget(
        runtime,
        run,
        target,
        error,
        automation.agentId
      )
      gate.accept({ ...accepted })
      if (host && accepted.chatSessionId) {
        await openReusedAutomationChat(runtime.parts.chats, host, accepted.chatSessionId)
      }
      return accepted
    }
  }
  return null
}

/** A closed chat still receives the queued prompt, so publish that tab without taking focus. */
async function openReusedAutomationChat(
  chats: ChatTabPublishing,
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: string
): Promise<void> {
  try {
    await publishChatTabInBackground(chats, host, sessionId)
  } catch (error) {
    console.error('[automations] reused chat tab was not opened:', error)
  }
}

/** Observe a chat automation run and release an unviewed one-shot session once it settles. */
export async function observeRuntimeAutomationChatRun(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  automation: Automation | undefined,
  signal: AbortSignal
): Promise<AutomationRunCompletionObservation> {
  const sentByRun = Boolean(automation?.bot)
  let observation: AutomationRunCompletionObservation
  try {
    const { observeAutomationChatRun } = await import('../observation/runtime-chat-run-observer')
    if (sentByRun) {
      const recovery = await import('../observation/self-sent-run-restart-recovery')
      await recovery.sendRunPromptKeptAtRestart(runtime, run, signal)
    }
    if (automation?.bot && run.chatSessionId) {
      const { observeBotAutomationRun } = await import('../observation/runtime-bot-run-observer')
      const botObservation = await observeBotAutomationRun(runtime, run, automation, signal)
      if (botObservation) {
        return botObservation
      }
    }
    observation = await observeAutomationChatRun(runtime, run, signal, sentByRun, {
      automation
    })
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    console.error('[automations] chat run observation failed:', error)
    const agent = tuiAgentDisplayName(automation?.agentId ?? 'Agent') ?? 'Agent'
    return {
      status: 'dispatch_failed',
      ...automationRunFailure('agentStoppedReporting', { agent })
    }
  }
  if (automation && !sentByRun && !automation.reuseSession && run.chatSessionId) {
    try {
      void getStructuredAgentSessionHost()
        ?.releaseIdleSession?.(run.chatSessionId)
        ?.catch((error: unknown) =>
          console.warn('[automations] could not release finished chat run:', error)
        )
    } catch (error) {
      console.warn('[automations] could not release finished chat run:', error)
    }
  }
  return observation
}
