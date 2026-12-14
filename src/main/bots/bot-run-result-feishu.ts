// An automation run's final message posted to the bot's paired owner's Feishu/Lark DM.
import type { Bot } from '../../shared/bot-types'
import { larkOwnerDmRefusalLine } from '../../shared/connector-bot-lark-contract'
import { larkOwnerPostUuid } from '../lark/lark-owner-dm'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const COPY = {
  failed: "The result couldn't be posted to your Feishu DM.",
  off: "Feishu / Lark isn't hosted on this computer, so the result wasn't posted.",
  startFailed: (reason: string): string =>
    `Feishu / Lark couldn't start on this computer${
      reason === 'credentials_unreadable'
        ? ' (the saved credentials are unreadable)'
        : reason
          ? ` (${reason})`
          : ''
    }, so the result wasn't posted.`
}

/** The running host, starting it the way the connector's other entry points do; else why not. */
async function startedLarkHost(
  runtime: OrcaRuntimeService
): Promise<{ host: OrcaRuntimeService['larkHost'] } | { error: string }> {
  if (runtime.larkHost) {
    return { host: runtime.larkHost }
  }
  const started = await runtime.larkHostLifecycle?.ensureStarted().catch(() => null)
  if (started?.status === 'ready') {
    return { host: started.host }
  }
  return { error: started?.status === 'failed' ? COPY.startFailed(started.reason) : COPY.off }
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
  // The whole result: the Lark layer sends a summary card plus a reply.md file when it is long, so
  // cutting it here would lose the end of an answer the DM would otherwise get in full.
  const posted = await deps
    .postToFeishuOwner(input.bot, input.message, `run-result:${input.runId}`)
    // A rejected post (an unreadable credential, say) is a delivery error, not a failed run.
    .catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : COPY.failed
    }))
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
      const started = await startedLarkHost(runtime)
      if ('error' in started) {
        return { ok: false, error: started.error }
      }
      const host = started.host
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
