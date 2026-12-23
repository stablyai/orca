import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AutomationService } from './automation-service'
import type { AutomationBotLauncher } from './launch/automation-launch'
import { runtimeBotAutomationSessions } from '../bots/bot-automation-sessions'
import { bindLookAroundToAutomations } from '../bots/bot-look-around-runtime'
import { bindGoogleTriggersToAutomations } from '../google/google-trigger-runtime'
import { runtimeBotRunResults } from '../bots/bot-run-results'
import { executeDeliverOnlyAutomation, runtimeBotDeliverOnlyDependencies } from './bot-deliver-only'
import { runtimeBotRunRefusals, runtimeBotRunsNotLaunched } from '../bots/bot-could-not-finish'
import { runtimeBotWaits } from '../bots/bot-waits'
import { runtimeChatHost } from '../external-conversations/external-conversation-chat'
import { OWNER_RPC_CALLER_SCOPE } from '../runtime/rpc/callers/rpc-caller-scope'

/** The scheduler's bot side: runs that open in a bot's chat, and the alert when one cannot. */
export function botAutomationServiceOptions(runtime: OrcaRuntimeService) {
  let loadedDispatcher: AutomationBotLauncher | null = null
  let pendingDispatcher: Promise<AutomationBotLauncher> | null = null
  const loadBotDispatcher = (): Promise<AutomationBotLauncher> => {
    if (loadedDispatcher) {
      return Promise.resolve(loadedDispatcher)
    }
    if (!pendingDispatcher) {
      const pending = import('./bot-automation-launch')
        .then(({ createBotAutomationDispatcher }) => {
          loadedDispatcher = createBotAutomationDispatcher(
            runtimeBotAutomationSessions(runtime),
            runtimeBotRunResults(runtime),
            {
              adopt: (conversation, chat, text) => {
                const adopted =
                  runtime.getExternalConversationSeam()?.adoptRun(conversation, chat, text) ?? false
                if (adopted) {
                  // A run's thread is the run's, never a new thread waiting to be opened.
                  runtime.markBotThreadSeen(chat.sessionId, OWNER_RPC_CALLER_SCOPE)
                }
                return adopted
              },
              ownerChat: async (conversation) => {
                const seam = runtime.getExternalConversationSeam()
                const chat =
                  seam &&
                  (await seam.goneChats.linkedChatOf(
                    { chat: runtimeChatHost(runtime) },
                    conversation
                  ))
                return chat ?? null
              },
              release: (conversation) =>
                runtime.getExternalConversationSeam()?.goneChats.release(conversation)
            }
          )
          return loadedDispatcher
        })
        .catch((error: unknown) => {
          if (pendingDispatcher === pending) {
            pendingDispatcher = null
          }
          throw error
        })
      pendingDispatcher = pending
    }
    return pendingDispatcher
  }
  const botDispatcher: AutomationBotLauncher = Object.assign(
    (request: Parameters<AutomationBotLauncher>[0]) =>
      loadedDispatcher
        ? loadedDispatcher(request)
        : loadBotDispatcher().then((dispatcher) => dispatcher(request)),
    {
      prepare: async () => {
        await loadBotDispatcher()
      }
    }
  )
  return {
    botDispatcher,
    botDeliverOnly: (request) =>
      executeDeliverOnlyAutomation(runtimeBotDeliverOnlyDependencies(runtime), {
        automation: request.automation,
        run: request.run,
        bot: request.target.bot,
        precheckResult: request.precheckResult,
        isOpen: request.gate?.open
      }),
    onRunRefused: runtimeBotRunRefusals(runtime),
    onRunNotLaunched: runtimeBotRunsNotLaunched(runtime)
  }
}

/** Bots' waits, Look around and Google triggers, on the runtime's scheduler. */
export function bindBotAutomations(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService
): void {
  service.once = runtimeBotWaits(runtime)
  runtime.inAutomationLane = (automationId, operation) =>
    service.runInAutomationLane(automationId, operation)
  bindLookAroundToAutomations(service, runtime)
  bindGoogleTriggersToAutomations(service, store, runtime)
}
