import { randomUUID } from 'node:crypto'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatch/dispatcher-stream-options'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { onTestFinished, vi } from 'vitest'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import * as botChatSession from './bot-chat-session'
import { botChatJournal } from './bot-chat-reads'
import { isBotGroupRouterSession } from './bot-look-around-policy'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'

export function routerTestPolicy() {
  const wiringRuntime = new OrcaRuntimeService(null)
  const { readOnlySession } = botStructuredSessionWiring({
    store: () => ({ getRepos: () => [] }),
    bots: wiringRuntime.bots,
    chats: botChatJournal(),
    work: wiringRuntime.botWork,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
    turnReplied() {}
  })
  return readOnlySession
}

export function stubRouterNativeStart(attach: (sessionId: string) => Promise<void>) {
  const startBotSession = vi
    .spyOn(botChatSession, 'startBotSession')
    .mockImplementation(async (runtime, bot, input) => {
      if (!input.sessionId || !isBotGroupRouterSession(input.sessionId)) {
        return realStartBotSession(runtime, bot, input)
      }
      await attach(input.sessionId)
      return input.sessionId
    })
  onTestFinished(() => startBotSession.mockRestore())
  return startBotSession
}

const realStartBotSession = botChatSession.startBotSession

export const callBotGroupTestRpc =
  (dispatcher: RpcDispatcher) =>
  (method: string, params: Record<string, unknown>, options: RpcDispatchStreamingOptions = {}) =>
    dispatcher.dispatch(
      { id: randomUUID(), authToken: '', method: `bots.groups.${method}`, params },
      { caller: DESKTOP_RPC_CALLER, ...options }
    )
