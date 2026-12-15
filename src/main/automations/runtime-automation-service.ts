import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import { readAutomationRunReceipt } from './launch/automation-run-receipt'
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { automationRunFailure } from '../../shared/automations/history/automation-run-failure-copy'
import type { Store } from '../persistence/loading-store/store'
import type { TopoRuntimeService } from '../runtime/topo-runtime'
import type { AutomationService } from './automation-service'
import { WorkflowAutomationService } from './workflow/workflow-automation-service'
import { createRuntimeRunTerminalRetention } from './terminal-retention/runtime-run-terminal-retention'
import { getHarnessRunService } from '../harness/harness-run-registry'
import {
  getTuiAgentDetectCommands,
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../shared/agent-launch/catalog/tui-agent-config'
import {
  AGENT_HOOKS_REVIEW_BLOCKED_ERROR,
  createRuntimeAutomationRunTerminalObserver
} from './observation/runtime-terminal-run-observer'
import { createRuntimeTerminalBlockedNotifier } from './observation/automation-run-owner-notice'
import { bindBotAutomations, botAutomationServiceOptions } from './bot-automation-service-wiring'
import { runtimeBotRunsNotLaunched } from '../bots/bot-could-not-finish'
import { automationSystemSettled } from './dispatch/automation-wake-settle'
import { createAutomationLaunchDispatchers } from './automation-launch-dispatchers'
import { sweepEarlierHookReviewRunTerminals } from './terminal-retention/hook-review-run-terminal-sweep'
import { runtimeRunWaitingForInputHandler } from './observation/automation-input-request-notice'

export function createRuntimeAutomationService(input: {
  store: Store
  runtime: TopoRuntimeService
  claudeUsage?: AutomationUsageClient
  codexUsage?: AutomationUsageClient
  /** Only server processes execute remote_host_service schedules. */
  allowRemoteHostScheduling: boolean
  isHostQuitting?: () => boolean
}): AutomationService {
  const { store, runtime, claudeUsage, codexUsage } = input
  const { chatDispatcher, launchTerminal, launchedHandles } = createAutomationLaunchDispatchers(
    store,
    runtime
  )
  const observer = createRuntimeAutomationRunTerminalObserver(
    runtime,
    {
      getAgentStatusRowsForPane: (paneKey) => runtime.getAgentStatusRowsForPane(paneKey),
      getAcceptedReply: (paneKey, leadTurnKey) =>
        runtime.getAcceptedAgentReply(paneKey, leadTurnKey),
      subscribeStatusChanges: (listener) => runtime.subscribeAgentStatusRowChanges(listener),
      agentCommandsForRun: (run) =>
        automationAgentCommands(
          store.listAutomations().find((entry) => entry.id === run.automationId)?.agentId
        )
    },
    createRuntimeTerminalBlockedNotifier(runtime, () => store.listAutomations())
  )
  const service = new WorkflowAutomationService(store, {
    claudeUsage,
    codexUsage,
    harnessRuns: async () => (await getHarnessRunService()?.listRuns()) ?? [],
    terminalObserver: {
      ...observer,
      resolveRunTerminal: (run) => {
        if (run.sessionKind === 'chat') {
          return `automation:${run.id}`
        }
        if (run.status === 'dispatching') {
          const records = runtime.openedAgentSessionRecordStore()
          const automation = store.listAutomations().find((entry) => entry.id === run.automationId)
          // A run that sends its own prompt (a chat, or any run of an agent identity) is settled, and
          // its owner told, by observeCompletion, not stranded silently.
          if (
            (records && readAutomationRunReceipt(records, run)) ||
            automation?.surface === 'chat' ||
            automation?.bot
          ) {
            return `automation:${run.id}`
          }
          if (!records) {
            void runtime.openAgentSessionRecordStore().catch((error: unknown) => {
              console.warn('[automations] could not read accepted Chat operation:', error)
            })
          }
          // An unconfirmed terminal prompt is never resumed after restart; the run strands.
          return null
        }
        return (
          (run.terminalPaneKey ? launchedHandles.get(run.terminalPaneKey) : undefined) ??
          observer.resolveRunTerminal(run)
        )
      },
      observeCompletion: async (handle, options) => {
        let run = options.run
        if (run && handle.startsWith('automation:')) {
          if (!run.chatSessionId) {
            const records = await runtime.openAgentSessionRecordStore()
            const automation = store
              .listAutomations()
              .find((entry) => entry.id === run?.automationId)
            const bot = automation?.bot
            // A run that sends its own prompt has no launch receipt: its prompt's chat is its receipt.
            const receipt =
              readAutomationRunReceipt(records, run) ??
              (bot
                ? await (
                    await import('./observation/self-sent-run-restart-recovery')
                  ).selfSentRunReceipt(runtime, run)
                : null)
            const agent = tuiAgentDisplayName(automation?.agentId ?? 'Agent') ?? 'Agent'
            if (!receipt) {
              if (automation && bot) {
                runtimeBotRunsNotLaunched(runtime)(automation)
              }
              return {
                status: 'dispatch_failed',
                ...automationRunFailure('agentUnconfirmedAfterRestart', { agent })
              }
            }
            const target =
              receipt.kind === 'terminal'
                ? (await import('./launch/automation-agent-run-result')).publishedLaunchTarget(
                    runtime,
                    receipt.launch
                  )
                : {
                    workspaceId: receipt.workspaceId,
                    sessionKind: 'chat' as const,
                    chatSessionId: receipt.sessionId,
                    terminalPaneKey: null,
                    terminalSessionId: null,
                    terminalPtyId: null
                  }
            // The code travels with the English so readers can translate both the run and the result.
            const failure = receipt.accepted
              ? { error: null }
              : automationRunFailure('agentCouldNotConfirmPromptOpenRun', { agent })
            run = await service.markDispatchResult({
              ...target,
              runId: run.id,
              status: receipt.accepted ? 'dispatched' : 'dispatch_failed',
              ...failure
            })
            if (!receipt.accepted) {
              if (automation && bot) {
                runtimeBotRunsNotLaunched(runtime)(automation)
              }
              return { status: 'dispatch_failed', ...failure }
            }
            if (receipt.kind === 'terminal') {
              handle = receipt.launch.outcome.handle
            }
          }
          if (run.sessionKind === 'chat') {
            const automation = store
              .listAutomations()
              .find((entry) => entry.id === run?.automationId)
            const { observeRuntimeAutomationChatRun } =
              await import('./launch/automation-chat-session-reuse')
            return await observeRuntimeAutomationChatRun(runtime, run, automation, options.signal, {
              onWaitingForInput: options.onWaitingForInput,
              inputWaitTimeoutMs: options.inputWaitTimeoutMs
            })
          }
        }
        const observation = await observer.observeCompletion(handle, { ...options, run })
        if (options.run && observation.error === AGENT_HOOKS_REVIEW_BLOCKED_ERROR) {
          sweepEarlierHookReviewRunTerminals({ store, runtime, service }, options.run)
        }
        return observation
      },
      onRunWaitingForInput: runtimeRunWaitingForInputHandler(runtime, (run) =>
        sweepEarlierHookReviewRunTerminals({ store, runtime, service }, run)
      )
    },
    isHostQuitting: input.isHostQuitting,
    onAutomationsChanged: (payload) => runtime.notifyAutomationsChanged(payload),
    allowRemoteHostScheduling: input.allowRemoteHostScheduling,
    ...botAutomationServiceOptions(runtime),
    chatDispatcher,
    terminalLauncher: {
      launch: launchTerminal,
      available: () => runtime.canOpenRunTerminals()
    },
    runTerminalRetention: (owner) => createRuntimeRunTerminalRetention(owner, store, runtime),
    workflowStepLauncher: async (request) =>
      (await import('./workflow/automation-workflow-step-launch')).launchAutomationWorkflowStep(
        runtime,
        request
      )
  })
  service.wakeGate.settled = () => automationSystemSettled()
  runtime.setAutomationService(service)
  bindBotAutomations(service, store, runtime)
  return service
}

function automationAgentCommands(agentId: string | undefined): string[] {
  if (!isTuiAgent(agentId)) {
    return []
  }
  const config = TUI_AGENT_CONFIG[agentId]
  return [...getTuiAgentDetectCommands(config), config.launchCmd]
}
