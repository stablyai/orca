import type { Store } from '../persistence/loading-store/store'
import type { TopoRuntimeService } from '../runtime/topo-runtime'
import type { AutomationService } from './automation-service'
import type { AutomationBotLauncher } from './launch/automation-launch'
import { runtimeBotAutomationSessions } from '../bots/bot-automation-sessions'
import { bindLookAroundToAutomations } from '../bots/bot-look-around-runtime'
import { bindBrainLibrarianToAutomations } from '../brain/brain-librarian-runtime'
import { bindGoogleTriggersToAutomations } from '../google/google-trigger-runtime'
import { runtimeBotRunResults } from '../bots/bot-run-results'
import { runtimeBotRunRefusals, runtimeBotRunsNotLaunched } from '../bots/bot-could-not-finish'
import { runtimeBotWaits } from '../bots/bot-waits'
import { runtimeChatHost } from '../external-conversations/external-conversation-chat'
import { OWNER_RPC_CALLER_SCOPE } from '../runtime/rpc/callers/rpc-caller-scope'

/** The scheduler's bot side: runs that open in a bot's chat, and the alert when one cannot. */
export function botAutomationServiceOptions(runtime: TopoRuntimeService) {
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
              adopt: (conversation, chat, text, slackThread) => {
                const adopted =
                  runtime
                    .getExternalConversationSeam()
                    ?.adoptRun(conversation, chat, text, slackThread) ?? false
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
    onRunRefused: runtimeBotRunRefusals(runtime),
    onRunNotLaunched: runtimeBotRunsNotLaunched(runtime)
  }
}

/** Bots' waits, Look around and Google triggers, on the runtime's scheduler. */
export function bindBotAutomations(
  service: AutomationService,
  store: Store,
  runtime: TopoRuntimeService
): void {
  service.once = runtimeBotWaits(runtime)
  runtime.inAutomationLane = (automationId, operation) =>
    service.runInAutomationLane(automationId, operation)
  bindLookAroundToAutomations(service, runtime)
  bindGoogleTriggersToAutomations(service, store, runtime)
  bindBrainLibrarianToAutomations(service, runtime, () => store.getSettings())
}
