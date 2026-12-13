import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import { readAutomationRunReceipt } from './launch/automation-run-receipt'
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import { automationRunFailure } from '../../shared/automations/history/automation-run-failure-copy'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { AutomationService } from './automation-service'
import { createRuntimeRunTerminalRetention } from './terminal-retention/runtime-run-terminal-retention'
import { automationAgentCommands } from './launch/automation-agent-commands'
import {
  AGENT_HOOKS_REVIEW_BLOCKED_ERROR,
  createRuntimeAutomationRunTerminalObserver
} from './observation/runtime-terminal-run-observer'
import { createRuntimeTerminalBlockedNotifier } from './observation/automation-run-owner-notice'
import { bindBotAutomations, botAutomationServiceOptions } from './bot-automation-service-wiring'
import { runtimeBotRunsNotLaunched } from '../bots/bot-could-not-finish'
import { automationSystemSettled } from './dispatch/automation-wake-settle'
import type { AutomationLaunch, AutomationLauncher } from './launch/automation-launch'
import type { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import type { launchAutomationTerminalAgent } from './launch/automation-terminal-launch'
import type { automationRunSetupSkip } from './launch/automation-run-setup-skip'
import { fleetAutomationLaunchers } from './fleet/automation-fleet-wiring'
import { armHostBotCopySweep } from '../bots/host-bot-copies/host-bot-copy-read'

const MAX_REMEMBERED_LAUNCHES = 256

type ChatLaunchDeps = {
  launchAutomationChatAgent: typeof launchAutomationChatAgent
  automationRunSetupSkip: typeof automationRunSetupSkip
}

type TerminalLaunchDeps = {
  launchAutomationTerminalAgent: typeof launchAutomationTerminalAgent
  automationRunSetupSkip: typeof automationRunSetupSkip
}

export function createRuntimeAutomationService(input: {
  store: Store
  runtime: OrcaRuntimeService
  claudeUsage?: AutomationUsageClient
  codexUsage?: AutomationUsageClient
  /** Only server processes execute remote_host_service schedules. */
  allowRemoteHostScheduling: boolean
  isHostQuitting?: () => boolean
}): AutomationService {
  const { store, runtime, claudeUsage, codexUsage } = input
  // Launch handles remain usable before pane-key lookup resolves.
  const launchedHandles = new Map<string, string>()
  let chatLaunchDeps: ChatLaunchDeps | null = null
  let terminalLaunchDeps: TerminalLaunchDeps | null = null
  const loadChatLaunchDeps = async (): Promise<ChatLaunchDeps> => {
    if (chatLaunchDeps) {
      return chatLaunchDeps
    }
    const [{ launchAutomationChatAgent: launch }, { automationRunSetupSkip: setupSkip }] =
      await Promise.all([
        import('./launch/automation-chat-agent-launch'),
        import('./launch/automation-run-setup-skip')
      ])
    chatLaunchDeps = { launchAutomationChatAgent: launch, automationRunSetupSkip: setupSkip }
    return chatLaunchDeps
  }
  const loadTerminalLaunchDeps = async (): Promise<TerminalLaunchDeps> => {
    if (terminalLaunchDeps) {
      return terminalLaunchDeps
    }
    const [{ launchAutomationTerminalAgent: launch }, { automationRunSetupSkip: setupSkip }] =
      await Promise.all([
        import('./launch/automation-terminal-launch'),
        import('./launch/automation-run-setup-skip')
      ])
    terminalLaunchDeps = {
      launchAutomationTerminalAgent: launch,
      automationRunSetupSkip: setupSkip
    }
    return terminalLaunchDeps
  }
  /** The agent started: the run keeps it even if the step limit ends during the setup lookup. */
  const finishLaunch = async (
    deps: Pick<ChatLaunchDeps, 'automationRunSetupSkip'>,
    request: Parameters<AutomationLauncher>[0],
    { terminalHandle, ...launched }: AutomationLaunch & { terminalHandle: string | null }
  ): Promise<AutomationLaunch> => {
    if (launched.terminalPaneKey && terminalHandle) {
      launchedHandles.set(launched.terminalPaneKey, terminalHandle)
      if (launchedHandles.size > MAX_REMEMBERED_LAUNCHES) {
        launchedHandles.delete(launchedHandles.keys().next().value ?? '')
      }
    }
    request.gate.accept(launched)
    return {
      ...launched,
      ...(await deps.automationRunSetupSkip(
        runtime,
        request.automation,
        request.target.repo,
        launched.workspaceId
      ))
    }
  }
  const fleet = fleetAutomationLaunchers(runtime, store)
  // Bots on fleet hosts are copied here as hosts answer, so a host's are kept once it is gone.
  armHostBotCopySweep(runtime)
  const chatDispatcher: AutomationLauncher = Object.assign(
    async (request: Parameters<AutomationLauncher>[0]) => {
      const deps = chatLaunchDeps ?? (await loadChatLaunchDeps())
      const opened = await deps.launchAutomationChatAgent(runtime, {
        ...request,
        runs: store.listAutomationRuns(request.automation.id)
      })
      return finishLaunch(deps, request, opened)
    },
    {
      prepare: async () => {
        await loadChatLaunchDeps()
      }
    }
  )
  const launchTerminal: AutomationLauncher = Object.assign(
    async (request: Parameters<AutomationLauncher>[0]) => {
      const deps = terminalLaunchDeps ?? (await loadTerminalLaunchDeps())
      const opened = await deps.launchAutomationTerminalAgent(runtime, {
        ...request,
        runs: store.listAutomationRuns(request.automation.id)
      })
      // Let the watcher retry wait timeouts until completion or its observation deadline.
      return finishLaunch(deps, request, opened)
    },
    {
      prepare: async () => {
        await loadTerminalLaunchDeps()
      }
    }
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
  const service = new AutomationService(store, {
    claudeUsage,
    codexUsage,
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
            try {
              // A bot automation sends its own prompt; any other chat run is launched with a receipt.
              const automation = store
                .listAutomations()
                .find((entry) => entry.id === run?.automationId)
              const sentByRun = Boolean(automation?.bot)
              const { observeAutomationChatRun } =
                await import('./observation/runtime-chat-run-observer')
              if (sentByRun) {
                const recovery = await import('./observation/self-sent-run-restart-recovery')
                await recovery.sendRunPromptKeptAtRestart(runtime, run, options.signal)
              }
              return await observeAutomationChatRun(runtime, run, options.signal, sentByRun, {
                automation
              })
            } catch (error) {
              if (options.signal.aborted) {
                throw error
              }
              console.error('[automations] chat run observation failed:', error)
              const agent =
                tuiAgentDisplayName(
                  store.listAutomations().find((entry) => entry.id === run?.automationId)
                    ?.agentId ?? 'Agent'
                ) ?? 'Agent'
              return {
                status: 'dispatch_failed',
                ...automationRunFailure('agentStoppedReporting', { agent })
              }
            }
          }
        }
        const observation = await observer.observeCompletion(handle, { ...options, run })
        if (options.run && observation.error === AGENT_HOOKS_REVIEW_BLOCKED_ERROR) {
          const markDispatchResult = service.markDispatchResult.bind(service)
          const blockedRun = options.run
          void import('./terminal-retention/hook-review-blocked-run-terminals')
            .then(({ closeEarlierHookReviewRunTerminals }) =>
              closeEarlierHookReviewRunTerminals({ store, runtime, markDispatchResult }, blockedRun)
            )
            .catch((error: unknown) => {
              console.warn('[automations] hook-review tab cleanup failed:', error)
            })
        }
        return observation
      }
    },
    isHostQuitting: input.isHostQuitting,
    onAutomationsChanged: (payload) => runtime.notifyAutomationsChanged(payload),
    allowRemoteHostScheduling: input.allowRemoteHostScheduling,
    ...botAutomationServiceOptions(runtime, fleet.bot),
    chatDispatcher: fleet.repo(chatDispatcher),
    terminalLauncher: {
      launch: fleet.repo(launchTerminal),
      available: () => runtime.canOpenRunTerminals()
    },
    runTerminalRetention: (owner) => createRuntimeRunTerminalRetention(owner, store, runtime)
  })
  service.wakeGate.settled = () => automationSystemSettled()
  runtime.setAutomationService(service)
  bindBotAutomations(service, store, runtime)
  return service
}
