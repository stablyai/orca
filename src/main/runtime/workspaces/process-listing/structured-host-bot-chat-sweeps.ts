import {
  closeFinishedBotChatsOnStart,
  createDailyQuietBotChatSweep,
  QUIET_BOT_CHAT_SWEEP_INTERVAL_MS
} from '../../../bots/bot-finished-chat-sweeps'
import type { RuntimeStructuredAgentSessionHostBootstrapContext } from '../../agent-session/installation/runtime-structured-agent-session-bootstrap'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** The chat host's start pass and daily quiet sweep that close finished bot chats. */
export function structuredHostBotChatSweeps(
  runtime: OrcaRuntimeService
): Pick<
  RuntimeStructuredAgentSessionHostBootstrapContext,
  'closeFinishedBotChatsOnStart' | 'onIdleSweepTick'
> {
  const sweep = createDailyQuietBotChatSweep(runtime, QUIET_BOT_CHAT_SWEEP_INTERVAL_MS, Date.now())
  return {
    closeFinishedBotChatsOnStart: () => {
      void closeFinishedBotChatsOnStart(runtime).catch((error: unknown) =>
        console.warn('[bots] could not close finished task chats at host start', error)
      )
    },
    onIdleSweepTick: async (now: number) => {
      await sweep(now)
    }
  }
}
