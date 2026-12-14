// An automation's Feishu result: a rejected post is a delivery error in the run, never a failed run,
// and a long result is not cut before the Lark layer can summarise it into a card plus reply.md.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { deliverFeishuResult, runtimeFeishuResult } from './bot-run-result-feishu'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverFeishuResult reads only id and name.
const BOT = { id: 'bot-scout', name: 'Scout' } as Bot

/** A runtime whose Lark host is not up yet, with the lifecycle that would start it. */
function lazyRuntime(ensureStarted: () => Promise<unknown>): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeFeishuResult reads only larkHost and larkHostLifecycle.
  return {
    larkHost: null,
    larkHostLifecycle: { ensureStarted }
  } as unknown as OrcaRuntimeService
}

describe('delivering a run result to the owner’s Feishu DM', () => {
  it('keeps a rejected post as a delivery error and notes it in the run', async () => {
    const notes: { noteId: string; text: string }[] = []
    const error = await deliverFeishuResult(
      {
        postToFeishuOwner: async () => {
          throw new Error('credential file unreadable')
        },
        noteToRun: async (_sessionId, noteId, text) => {
          notes.push({ noteId, text })
        }
      },
      { bot: BOT, sessionId: 'chat-run-1', runId: 'run-1', message: 'All green.' }
    )
    expect(error).toBe('credential file unreadable')
    expect(notes).toEqual([
      { noteId: 'result-not-posted:run-1', text: 'credential file unreadable' }
    ])
  })

  it('hands the full message to the owner post instead of a client-sized cut', async () => {
    const long = `${'x'.repeat(20 * 1024)} END OF THE RESULT`
    const posted: string[] = []
    const error = await deliverFeishuResult(
      {
        postToFeishuOwner: async (_bot, text) => {
          posted.push(text)
          return { ok: true }
        },
        noteToRun: async () => {}
      },
      { bot: BOT, sessionId: 'chat-run-1', runId: 'run-2', message: long }
    )
    expect(error).toBeUndefined()
    expect(posted[0]).toBe(long)
  })

  it('keeps the refusal line the host gave, and notes it once', async () => {
    const notes: string[] = []
    const error = await deliverFeishuResult(
      {
        postToFeishuOwner: async () => ({
          ok: false,
          error: 'This bot has more than one Feishu / Lark app, and none is its preferred one'
        }),
        noteToRun: async (_sessionId, _noteId, text) => {
          notes.push(text)
        }
      },
      { bot: BOT, sessionId: 'chat-run-1', runId: 'run-3', message: 'All green.' }
    )
    expect(error).toContain('more than one Feishu / Lark app')
    expect(notes).toHaveLength(1)
  })

  it('starts the Lark host lazily for an automation result', async () => {
    const posted: unknown[] = []
    const host = {
      postToBotOwner: async (input: unknown) => {
        posted.push(input)
        return { ok: true, appId: 'cli_a1b2c3d4e5f60001' }
      }
    }
    const delivered = await runtimeFeishuResult(
      lazyRuntime(async () => ({ status: 'ready', host }))
    ).postToFeishuOwner(BOT, 'All green.', 'run-result:run-9')
    expect(delivered).toEqual({ ok: true })
    expect(posted).toHaveLength(1)
  })

  it('says the connector could not start, with the reason, instead of "isn’t hosted"', async () => {
    const unreadable = await runtimeFeishuResult(
      lazyRuntime(async () => ({ status: 'failed', reason: 'credentials_unreadable' }))
    ).postToFeishuOwner(BOT, 'All green.', 'run-result:run-10')
    expect(unreadable).toEqual({
      ok: false,
      error:
        "Feishu / Lark couldn't start on this computer (the saved credentials are unreadable), so the result wasn't posted."
    })

    const failed = await runtimeFeishuResult(
      lazyRuntime(async () => ({ status: 'failed', reason: 'host_start_failed' }))
    ).postToFeishuOwner(BOT, 'All green.', 'run-result:run-11')
    expect(failed.error).toContain('(host_start_failed)')

    const off = await runtimeFeishuResult(
      lazyRuntime(async () => ({ status: 'off' }))
    ).postToFeishuOwner(BOT, 'All green.', 'run-result:run-12')
    expect(off).toEqual({
      ok: false,
      error: "Feishu / Lark isn't hosted on this computer, so the result wasn't posted."
    })

    // A lifecycle that throws is a "not hosted" answer, never an unhandled rejection.
    const threw = await runtimeFeishuResult(
      lazyRuntime(async () => {
        throw new Error('boom')
      })
    ).postToFeishuOwner(BOT, 'All green.', 'run-result:run-13')
    expect(threw).toEqual({
      ok: false,
      error: "Feishu / Lark isn't hosted on this computer, so the result wasn't posted."
    })
  })
})
