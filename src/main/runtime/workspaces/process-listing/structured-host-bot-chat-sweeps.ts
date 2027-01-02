import { closeFinishedThenWakeBotChats } from '../../../bots/chats/bot-chat-restart-wake'
import { syncDefaultBotHomePermissions } from '../../../bots/workspaces/bot-home-permission-sync'
import {
  createDailyQuietBotChatSweep,
  QUIET_BOT_CHAT_SWEEP_INTERVAL_MS
} from '../../../bots/chats/bot-finished-chat-sweeps'
import { resumeBotHandOvers } from '../../rpc/methods/bot-move'
import { resumeBotDeletions } from '../../rpc/methods/bots/roster/delete-cleanup'
import type { RuntimeStructuredAgentSessionHostBootstrapContext } from '../../agent-session/installation/runtime-structured-agent-session-bootstrap'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** The chat host's start pass and daily quiet sweep that close finished bot chats; the start pass
 *  first finishes deletes and moves a restart cut, puts Default bots' Home chats on the Settings default, then wakes the bot chats a restart held. */
export function structuredHostBotChatSweeps(
  runtime: OrcaRuntimeService
): Pick<
  RuntimeStructuredAgentSessionHostBootstrapContext,
  'closeFinishedBotChatsOnStart' | 'onIdleSweepTick'
> {
  const sweep = createDailyQuietBotChatSweep(runtime, QUIET_BOT_CHAT_SWEEP_INTERVAL_MS, Date.now())
  return {
    closeFinishedBotChatsOnStart: () =>
      void resumeBotDeletions(runtime)
        .catch((error: unknown) => console.warn('[bots] could not read cut deletes', error))
        .then(() => runtime.parts.bots.records.arrivals.resume())
        .then(() => runtime.parts.bots.records.departures.resume())
        .then(() => resumeBotHandOvers(runtime))
        .catch((error: unknown) => console.warn('[bots] could not read cut moves', error))
        .then(() => runtime.parts.bots.records.oldOwners.settle())
        .then(() => runtime.parts.bots.records.ownerOffers.settle())
        .then(() => syncDefaultBotHomePermissions(runtime))
        .catch((error: unknown) =>
          console.warn('[bots] could not put Home chats on the permission default', error)
        )
        .then(() => closeFinishedThenWakeBotChats(runtime)),
    onIdleSweepTick: async (now: number) => {
      await sweep(now)
    }
  }
}
