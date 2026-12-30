// The runtime's one Look around runner, shared by the scheduler tick, Look now and a bot's onboarding.
import { onSavedAccountSelected } from '../../providers/accounts/selected-saved-account'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { AutomationService } from '../../automations/automation-service'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botTurns, runtimeBotAutomationSessions } from '../runs/bot-automation-sessions'
import { botBackgroundUsageLimit } from '../automations/bot-background-usage-limit'
import { systemBackgroundRunPower } from '../automations/bot-background-run-power'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { writeInChat } from '../chats/bot-chat-status-line'
import { lookAroundOffNoteBody } from '../../../shared/bots/look-around/bot-look-around-off-note'
import {
  limitedLookContinuesInItsChat,
  LOOK_FAILURES_TO_TURN_OFF,
  supersededLimitedLooks
} from './bot-look-around-failures'
import { BotLookAroundRunner } from './bot-look-around-runner'
import { watchContinuedLooks } from './bot-look-around-continued'
import { closeSupersededLooks } from './bot-superseded-look-close'
import { watchBotTurnEnds } from '../runs/bot-run-turn-watch'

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
    bots: () => (runtime.parts.bots.records.enabled() ? runtime.parts.bots.records.list() : []),
    unsettled: runtime.parts.bots.unsettledBotSessions,
    store: runtime.parts.bots.lookAround,
    hadConversation: async (bot) =>
      (await runtime.parts.chats.listChatSessionTabs(folderWorkspaceKey(bot.folderWorkspaceId)))
        .length > 0,
    sessions: runtimeBotAutomationSessions(runtime),
    stopTurn: botTurns.stop,
    turnRunning: botTurns.running,
    ...botBackgroundUsageLimit(runtime),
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
    closeSupersededLooks: async (sessionIds) => {
      if (sessionIds.length > 0) {
        await closeSupersededLooks(await requireStructuredHost(runtime), sessionIds)
      }
    },
    watchTurns: async () => watchBotTurnEnds(await requireStructuredHost(runtime)),
    turnOff: async (bot) => {
      await runtime.parts.bots.records.update(bot.id, { lookAround: { on: false } })
      writeInChat(
        bot.chatSessionId ?? undefined,
        lookAroundOffNoteBody({ botId: bot.id, count: LOOK_FAILURES_TO_TURN_OFF }),
        'look-around'
      )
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
    .then((host) =>
      // The continued look is the newest, so the limited looks before it are superseded.
      watchContinuedLooks(host, runtime.parts.bots.lookAround, Date.now, (botId) => {
        void closeSupersededLooks(
          host,
          supersededLimitedLooks(runtime.parts.bots.lookAround.get(botId).runs)
        )
      })
    )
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
  const hasEnabledBots = (): boolean =>
    runtime.parts.bots.records.enabled() && runtime.parts.bots.records.list().length > 0
  // Deferred so a failure here, even building a runner, never stops the scheduler's own tick.
  service.onTick = () => {
    if (runners.has(runtime) || hasEnabledBots()) {
      void Promise.resolve()
        .then(() => runtimeLookAroundRunner(runtime).tick())
        .catch((error: unknown) => console.warn('[bots] look-around tick failed', error))
    }
    if (tidyUpLoaded || hasEnabledBots()) {
      void import('../soul-memory/bot-memory-tidy-up-runtime')
        .then(({ runtimeTidyUpRunner }) => {
          tidyUpLoaded = true
          return runtimeTidyUpRunner(runtime).tick()
        })
        .catch((error: unknown) => console.warn('[bots] tidy-up tick failed', error))
    }
    // A usage-limit wait whose reset passed with no continue scheduled ends on this minute.
    void Promise.resolve()
      .then(() => runtime.parts.bots.botItems.usageLimitTick(Date.now()))
      .catch((error: unknown) => console.warn('[bots] usage-limit tick failed', error))
    // Note-only Waiting items past 3 days check back once (throttled & idle-sleeping in BotItemsHost).
    if (hasEnabledBots()) {
      void Promise.resolve()
        .then(() => runtime.parts.bots.botItems.waitingCheckBackTick(Date.now()))
        .catch((error: unknown) => console.warn('[bots] waiting check-back tick failed', error))
      if (
        runtime.parts.bots.records
          .list()
          .some((bot) => typeof bot.tempRetentionDays === 'number' && bot.tempRetentionDays >= 1)
      ) {
        void import('../temp-files/bot-temp-cleanup-runtime')
          .then(({ runtimeBotTempCleanupScheduler }) =>
            runtimeBotTempCleanupScheduler(runtime).tick()
          )
          .catch((error: unknown) => console.warn('[bots] temp clean-up tick failed', error))
      }
    }
  }
}
