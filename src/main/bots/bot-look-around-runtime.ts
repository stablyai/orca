// The runtime's one Look around runner, shared by the scheduler tick, Look now and a bot's onboarding.
import {
  onSavedAccountSelected,
  selectedSavedAccount
} from '../providers/accounts/selected-saved-account'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AutomationService } from '../automations/automation-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botTurns, runtimeBotAutomationSessions } from './bot-automation-sessions'
import { systemBackgroundRunPower } from './bot-background-run-power'
import { requireStructuredHost } from './bot-chat-session'
import { noteInChat } from './bot-chat-status-line'
import {
  limitedLookContinuesInItsChat,
  LOOK_FAILURES_TO_TURN_OFF
} from './bot-look-around-failures'
import { BotLookAroundRunner } from './bot-look-around-runner'
import { watchContinuedLooks } from './bot-look-around-continued'

const LOOK_TURNED_OFF = `Look around turned off: the last ${LOOK_FAILURES_TO_TURN_OFF} looks failed. Turn it back on in Settings.`
import { watchBotTurnEnds } from './bot-run-turn-watch'
import { botAskRechecksEnabled, runtimeAskRechecks } from './bot-item-ask-recheck-runtime'

const runners = new WeakMap<object, BotLookAroundRunner>()
const continuedLookWatches = new WeakSet<object>()

export function isRegisteredLookOpening(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string,
  clientMessageId: string
): boolean {
  return runners.get(runtime)?.ownsOpening(botId, sessionId, clientMessageId) ?? false
}

export function runtimeLookAroundRunner(runtime: OrcaRuntimeService): BotLookAroundRunner {
  watchContinuedLooksOnce(runtime)
  const existing = runners.get(runtime)
  if (existing) {
    return existing
  }
  const runner = new BotLookAroundRunner({
    bots: () => (runtime.bots.enabled() ? runtime.bots.list() : []),
    store: runtime.lookAround,
    hadConversation: async (bot) =>
      (await runtime.listChatSessionTabs(folderWorkspaceKey(bot.folderWorkspaceId))).length > 0,
    sessions: runtimeBotAutomationSessions(runtime),
    stopTurn: botTurns.stop,
    turnRunning: botTurns.running,
    usageLimitOf: async (sessionId) => {
      const host = await requireStructuredHost(runtime)
      const cut = await (await host.journalReads(sessionId)).usageLimitCut()
      if (!cut) {
        return null
      }
      // The saved account the cut's launch ran on, when its record still names that launch.
      const launched = host.deps.store.getRecord(sessionId)?.launchedAccount
      const accountId = launched?.fence === cut.fence ? launched?.accountId : undefined
      return {
        ...(cut.resetsAt === undefined ? {} : { resetsAt: cut.resetsAt }),
        ...(accountId ? { accountId } : {})
      }
    },
    selectedAccount: selectedSavedAccount,
    usageLimitContinues: async (sessionId) => {
      const host = await requireStructuredHost(runtime)
      const cut = await (await host.journalReads(sessionId)).usageLimitCut()
      return limitedLookContinuesInItsChat({
        running: botTurns.running(sessionId),
        stillLimited: cut !== null,
        continueScheduled:
          !!cut && host.usageLimitContinue.readState(sessionId, cut)?.state === 'scheduled'
      })
    },
    watchTurns: async () => watchBotTurnEnds(await requireStructuredHost(runtime)),
    turnOff: async (bot) => {
      await runtime.bots.update(bot.id, { lookAround: { on: false } })
      noteInChat(bot.chatSessionId ?? undefined, LOOK_TURNED_OFF)
    },
    power: systemBackgroundRunPower(),
    now: Date.now
  })
  runners.set(runtime, runner)
  return runner
}

/** A look its usage limit stopped finishes in the turn that continues it, whoever sends it.
 *  Watched once per runtime; a host that couldn't start yet is tried again on the next call. */
function watchContinuedLooksOnce(runtime: OrcaRuntimeService): void {
  if (continuedLookWatches.has(runtime)) {
    return
  }
  continuedLookWatches.add(runtime)
  void requireStructuredHost(runtime)
    .then((host) => watchContinuedLooks(host, runtime.lookAround, Date.now))
    .catch((error: unknown) => {
      continuedLookWatches.delete(runtime)
      console.warn('[bots] could not watch continued looks', error)
    })
}

/** Looks, tidy-ups and usage-limit waits ride the host's automation scheduler: its minute tick,
 *  while it runs. */
export function bindLookAroundToAutomations(
  service: Pick<AutomationService, 'onTick'>,
  runtime: OrcaRuntimeService
): void {
  // A new saved account lifts a look's wait for the limit another account hit: look now.
  onSavedAccountSelected(() => {
    void Promise.resolve()
      .then(() => runtimeLookAroundRunner(runtime).tick())
      .catch((error: unknown) => console.warn('[bots] look-around tick failed', error))
  })
  let tidyUpLoaded = false
  const hasEnabledBots = (): boolean => runtime.bots.enabled() && runtime.bots.list().length > 0
  // Question re-checks check their wakes at start, before any is handed over; off by default, and
  // off after an enabled run, the wakes still open are retired.
  const recheckStart = () =>
    void Promise.resolve()
      .then(() =>
        botAskRechecksEnabled()
          ? runtimeAskRechecks(runtime).start()
          : runtimeAskRechecks(runtime).drain()
      )
      .catch((error: unknown) => console.warn('[bots] question re-check start failed', error))
  recheckStart()
  // Deferred so a failure here, even building a runner, never stops the scheduler's own tick.
  service.onTick = () => {
    if (runners.has(runtime) || hasEnabledBots()) {
      void Promise.resolve()
        .then(() => runtimeLookAroundRunner(runtime).tick())
        .catch((error: unknown) => console.warn('[bots] look-around tick failed', error))
    }
    if (tidyUpLoaded || hasEnabledBots()) {
      void import('./bot-memory-tidy-up-runtime')
        .then(({ runtimeTidyUpRunner }) => {
          tidyUpLoaded = true
          return runtimeTidyUpRunner(runtime).tick()
        })
        .catch((error: unknown) => console.warn('[bots] tidy-up tick failed', error))
    }
    // A usage-limit wait whose reset passed with no continue scheduled ends on this minute.
    void Promise.resolve()
      .then(() => runtime.botItems.usageLimitTick(Date.now()))
      .catch((error: unknown) => console.warn('[bots] usage-limit tick failed', error))
    // An item question unanswered for an hour wakes its bot's Home Chat once, when switched on.
    if (botAskRechecksEnabled()) {
      void Promise.resolve()
        .then(() => runtimeAskRechecks(runtime).tick(Date.now()))
        .catch((error: unknown) => console.warn('[bots] question re-check tick failed', error))
    } else {
      recheckStart()
    }
  }
}
