import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AutomationService } from './automation-service'
import type { AutomationBotLauncher } from './launch/automation-launch'
import type { BotPrecheckHomeOf, BotPrecheckRefusal } from './dispatch/bot-automation-precheck-env'
import {
  automationPersonRefusal,
  runtimeBotAutomationSessions
} from '../bots/runs/bot-automation-sessions'
import { recordedAutomationHome } from '../bots/access/bot-conversation-acts-for'
import { bindLookAroundToAutomations } from '../bots/look-around/bot-look-around-runtime'
import { bindGoogleTriggersToAutomations } from '../google/google-trigger-runtime'
import { bindFleetTriggersToAutomations } from './fleet/fleet-trigger-runs'
import { runtimeBotRunResults } from '../bots/runs/bot-run-results'
import {
  runtimeBotRunRefusals,
  runtimeBotRunsNotLaunched
} from '../bots/automations/bot-could-not-finish'
import { runtimeBotWaits } from '../bots/automations/bot-waits'
import { runtimeChatHost } from '../external-conversations/external-conversation-chat'
import { isFromBeforeLevels } from '#shared/bots/sharing/bot-team-shares'
import { OWNER_RPC_CALLER_SCOPE } from '../runtime/rpc/callers/rpc-caller-scope'

/** The scheduler's bot side: runs that open in a bot's chat, and the alert when one cannot. */
export function botAutomationServiceOptions(
  runtime: OrcaRuntimeService,
  placed: (launcher: AutomationBotLauncher) => AutomationBotLauncher = (launcher) => launcher
) {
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
                  runtime.parts.bots
                    .getExternalConversationSeam()
                    ?.adoptRun(conversation, chat, text) ?? false
                if (adopted) {
                  // A run's thread is the run's, never a new thread waiting to be opened.
                  runtime.parts.bots.markBotThreadSeen(chat.sessionId, OWNER_RPC_CALLER_SCOPE)
                }
                return adopted
              },
              ownerChat: async (conversation) => {
                const seam = runtime.parts.bots.getExternalConversationSeam()
                const chat =
                  seam &&
                  (await seam.goneChats.linkedChatOf(
                    { chat: runtimeChatHost(runtime) },
                    conversation
                  ))
                return chat ?? null
              },
              release: (conversation) =>
                runtime.parts.bots.getExternalConversationSeam()?.goneChats.release(conversation)
            },
            (bot) => runtime.parts.bots.records.workChoices(bot),
            (...admitted) =>
              runtime.parts.commands.automationController.withdrawFailedStarts(...admitted)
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
  const botPrecheckHomeOf: BotPrecheckHomeOf = (bot, target) =>
    recordedAutomationHome(runtime, bot, target)
  const botPrecheckRefusal: BotPrecheckRefusal = (bot, target) => {
    const person = target.home && { botId: bot.id, accountId: target.home }
    // Theirs from before there were levels, when they could add one: it runs on.
    const hadFullAccess = bot.shares?.some(
      (share) =>
        share.kind === 'account' && share.accountId === target.home && isFromBeforeLevels(share)
    )
    // The command runs as its chat, where Orca can't tell it is the Member's and not the owner's.
    return person &&
      !hadFullAccess &&
      runtime.parts.bots.records.shareRoles.roleNow(person) === 'member'
      ? 'A Member’s automation may not run a check command.'
      : automationPersonRefusal(runtime, bot, target)
  }
  return {
    botDispatcher: placed(botDispatcher),
    botPrecheckHomeOf,
    botPrecheckRefusal,
    onRunRefused: runtimeBotRunRefusals(runtime),
    onRunNotLaunched: runtimeBotRunsNotLaunched(runtime)
  }
}

/** Bots' waits, Look around, Google and fleet triggers, on the runtime's scheduler. */
export function bindBotAutomations(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService
): void {
  service.once = runtimeBotWaits(runtime)
  runtime.parts.bots.inAutomationLane = (automationId, operation) =>
    service.runAutomationRemoval(automationId, operation)
  bindLookAroundToAutomations(service, runtime)
  bindGoogleTriggersToAutomations(service, store, runtime)
  const unbindFleet = bindFleetTriggersToAutomations({
    automations: () => store.listAutomations(),
    runForEvent: (automationId, event) =>
      runtime.parts.commands.automations.runForEvent(automationId, event)
  })
  const stop = service.stop.bind(service)
  service.stop = () => {
    unbindFleet()
    stop()
  }
}
