// An automation's Feishu result: a rejected post is a delivery error in the run, never a failed run,
// and a long result is not cut before the Lark layer can summarise it into a card plus reply.md.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { deliverFeishuResult } from './bot-run-result-feishu'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverFeishuResult reads only id and name.
const BOT = { id: 'bot-scout', name: 'Scout' } as Bot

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
})
