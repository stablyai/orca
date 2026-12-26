import { closeFinishedThenWakeBotChats } from '../../../bots/chats/bot-chat-restart-wake'
import { syncDefaultBotHomePermissions } from '../../../bots/workspaces/bot-home-permission-sync'
import {
  createDailyQuietBotChatSweep,
  QUIET_BOT_CHAT_SWEEP_INTERVAL_MS
} from '../../../bots/chats/bot-finished-chat-sweeps'
import type { RuntimeStructuredAgentSessionHostBootstrapContext } from '../../agent-session/installation/runtime-structured-agent-session-bootstrap'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** The chat host's start pass and daily quiet sweep that close finished bot chats; the start pass
 *  first puts Default bots' Home chats on the Settings default, then wakes the bot chats a restart held. */
export function structuredHostBotChatSweeps(
  runtime: OrcaRuntimeService
): Pick<
  RuntimeStructuredAgentSessionHostBootstrapContext,
  'closeFinishedBotChatsOnStart' | 'onIdleSweepTick'
> {
  const sweep = createDailyQuietBotChatSweep(runtime, QUIET_BOT_CHAT_SWEEP_INTERVAL_MS, Date.now())
  return {
    closeFinishedBotChatsOnStart: () =>
      void syncDefaultBotHomePermissions(runtime)
        .catch((error: unknown) =>
          console.warn('[bots] could not put Home chats on the permission default', error)
        )
        .then(() => closeFinishedThenWakeBotChats(runtime)),
    onIdleSweepTick: async (now: number) => {
      await sweep(now)
    }
  }
}
