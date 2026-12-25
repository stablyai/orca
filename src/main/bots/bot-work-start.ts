// Records a worker a bot started, under the conversation or chat its turn came from.
import { z } from 'zod'
import { CONNECTOR_SOURCES } from '../../shared/connectors/external-conversation-link'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { Bot } from '../../shared/bot-types'
import { botOfHome } from './bot-home-membership'
import type { BotTurnAddress, BotWorkRecord } from './bot-work-record'
import type { BotWorkHost } from './bot-work-store'

/** Reads which conversation a bot's turn is when a worker start begins, so a message arriving while
 *  it starts can't move it; records the worker once it started. A turn no connector conversation
 *  named (Home, any other chat, a group room, an automation run) records under the chat itself.
 *  The returned recorder's promise settles once the row is written (or the write failed and was
 *  logged); it never rejects. */
export function prepareBotWorkerStart(
  runtime: {
    bots: { list: () => readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[] }
    botWork: Pick<BotWorkRecord, 'turnOf' | 'started'>
    /** 'local', or the paired server a Dispatch runs on. */
    hostOf: (dispatchId: string) => BotWorkHost
  },
  callerSession: { sessionId: string; workspaceId: string } | undefined
) {
  const turn = Promise.resolve()
    .then(async (): Promise<BotTurnAddress | null> => {
      const bot = botOfHome(runtime.bots, callerSession)
      if (!bot || !callerSession) {
        return null
      }
      return (
        (await runtime.botWork.turnOf(callerSession.sessionId)) ?? {
          botId: bot.id,
          address: { source: 'chat', externalId: callerSession.sessionId },
          askedInApp: true
        }
      )
    })
    .catch(warnUnrecorded)
  const record = ({ taskId, dispatchId }: { taskId: string; dispatchId: string }) =>
    turn
      .then(async (address) => {
        if (address) {
          const host = runtime.hostOf(dispatchId)
          await runtime.botWork.started(address, { taskId, dispatchId, host })
        }
      })
      .catch((error: unknown) => {
        warnUnrecorded(error)
      })
  return Object.assign(record, { turn })
}

const savedBotTurn = lazyZodSchema(() =>
  z.object({
    requestKey: z.string(),
    startedAt: z.number(),
    turn: z.object({
      botId: z.string(),
      askedInApp: z.boolean().optional(),
      address: z.object({ source: z.enum([...CONNECTOR_SOURCES, 'chat']), externalId: z.string() })
    })
  })
)

export async function recoverBotWorkerStart(
  botWork: Pick<BotWorkRecord, 'started'>,
  saved: string | null,
  requestKey: string,
  start: { taskId: string; dispatchId: string; host: BotWorkHost }
): Promise<void> {
  if (!saved) {
    return
  }
  try {
    const { turn, startedAt, requestKey: originalKey } = savedBotTurn.parse(JSON.parse(saved))
    if (originalKey === requestKey) {
      await botWork.started(turn, { ...start, recoveredAtStart: startedAt })
    }
  } catch (error) {
    warnUnrecorded(error)
  }
}

function warnUnrecorded(error: unknown): null {
  console.warn('[bots] recording a bot worker failed', error)
  return null
}
