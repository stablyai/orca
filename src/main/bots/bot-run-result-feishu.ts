// An automation run's final message posted to the bot's paired owner's Feishu/Lark DM.
import type { Bot } from '../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import { larkOwnerDmRefusalLine } from '../../shared/connector-bot-lark-contract'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import { larkOwnerPostUuid } from '../lark/lark-owner-dm'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const COPY = {
  failed: "The result couldn't be posted to your Feishu DM.",
  off: "Feishu / Lark isn't hosted on this computer, so the result wasn't posted."
}

/** How the result path posts to Feishu. */
export type FeishuResultDelivery = {
  postToFeishuOwner(bot: Bot, text: string, uuid: string): Promise<{ ok: boolean; error?: string }>
}

/** Where an unposted result shows, in the run's own conversation. */
type FeishuResultNotes = {
  noteToRun(sessionId: string, noteId: string, text: string): Promise<unknown>
}

/** Posts a run's final message to the owner DM; the error when it could not, else undefined. */
export async function deliverFeishuResult(
  deps: FeishuResultDelivery & FeishuResultNotes,
  input: { bot: Bot; sessionId: string; runId: string; message: string }
): Promise<string | undefined> {
  const text = capAnswer(input.message, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
  const posted = await deps.postToFeishuOwner(input.bot, text, `run-result:${input.runId}`)
  if (posted.ok) {
    return undefined
  }
  const error = posted.error ?? COPY.failed
  await deps
    .noteToRun(input.sessionId, `result-not-posted:${input.runId}`, error)
    .catch((noteError: unknown) =>
      console.warn('[bots] could not note an unposted result in its run', noteError)
    )
  return error
}

/** The real delivery: the host proves the destination; no host means nothing leaves. */
export function runtimeFeishuResult(runtime: OrcaRuntimeService): FeishuResultDelivery {
  return {
    postToFeishuOwner: async (bot, text, uuid) => {
      const host = runtime.larkHost
      if (!host) {
        return { ok: false, error: COPY.off }
      }
      const posted = await host.postToBotOwner({
        botId: bot.id,
        text,
        uuid: larkOwnerPostUuid(uuid)
      })
      return posted.ok
        ? { ok: true }
        : { ok: false, error: larkOwnerDmRefusalLine(posted, "this bot's owner") }
    }
  }
}
