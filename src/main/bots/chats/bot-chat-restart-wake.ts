// A bot's own chat that a restart caught idle, or still starting, holds the other agents' mail it had
// not taken. Once this start knows which chats the last run cut, the others may be started to take it.
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { allowBotChatRestartWake } from '../../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission'
import type { StructuredAgentSessionLaunchContinuationOnce } from '../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AgentMailPart } from '../../runtime/orchestration/mailbox/agent-mail-part'
import type { BotController } from '../core/bot-controller'
import { closeFinishedBotChatsOnStart } from './bot-finished-chat-sweeps'
import { isBotOwnChat } from './bot-own-chat'
import { botOfSession } from './bot-session-tabs'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

type BotChatRestartWakeRuntime = {
  parts: {
    bots: {
      records: Pick<BotController, 'list' | 'enabled'> & {
        departures: Pick<BotController['departures'], 'leaving'>
      }
    }
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    chats: {
      structuredAgentSessionLaunchContinuation: Pick<
        StructuredAgentSessionLaunchContinuationOnce,
        'continued'
      >
    }
    mail: Pick<AgentMailPart, 'redriveRestoredStructuredMail'>
  }
}

/** An unpaused bot's own chat with bots on; never a worker a Dispatch started in its home. */
function wakeableBotChat(runtime: BotChatRestartWakeRuntime, sessionId: string): boolean {
  const bot = runtime.parts.bots.records.enabled()
    ? botOfSession(runtime.parts.bots.records, sessionId)
    : null
  if (!bot || bot.paused || runtime.parts.bots.records.departures.leaving().has(bot.id)) {
    return false
  }
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId)
  return Boolean(
    store && record && isBotOwnChat(record, runtime.parts.orchestration.getOrchestrationDb(), store)
  )
}

/** Detached from the chat host's install, which startup restoration waits on before the continuation
 *  can start. Waits for the continuation that ran (a retried restoration's included); one that failed
 *  or never ran leaves what the last run cut unknown, so no bot chat is woken. */
export function wakeRestartHeldBotChats(runtime: BotChatRestartWakeRuntime): void {
  void runtime.parts.chats.structuredAgentSessionLaunchContinuation.continued
    .then(async (settled) => {
      if (settled.cutUnknown) {
        return
      }
      const cut = new Set([
        ...settled.cutByLastRun,
        ...settled.continued,
        ...((await settled.goneCut) ?? [])
      ])
      const outsideCut = (sessionId: string | undefined): boolean =>
        sessionId !== undefined && !cut.has(sessionId) && wakeableBotChat(runtime, sessionId)
      allowBotChatRestartWake(outsideCut)
      // Mail an earlier pass skipped before this was known; with the database not open yet, its
      // opening pass reaches these chats instead.
      runtime.parts.mail.redriveRestoredStructuredMail(outsideCut)
    })
    .catch((error: unknown) => {
      console.warn('[bots] could not wake bot chats a restart held', error)
    })
}

/** At host start, once closed chats are known: close finished bot chats, then wake those a restart
 *  held, so a chat the close pass took stays closed. */
export function closeFinishedThenWakeBotChats(runtime: OrcaRuntimeService): void {
  void closeFinishedBotChatsOnStart(runtime)
    .catch((error: unknown) =>
      console.warn('[bots] could not close finished task chats at host start', error)
    )
    .then(() => wakeRestartHeldBotChats(runtime))
}
