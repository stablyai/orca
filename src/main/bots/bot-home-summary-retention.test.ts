import { expect, it } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotLookAroundStore, lookAroundFileIo } from './look-around/bot-look-around-store'
import { isProtectedBackgroundRun } from './chats/bot-finished-chat-eligibility'

it('keeps the latest Home summary independently of finished Tidy-up history while older summaries can close', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-summary-retention-'))
  try {
    const file = join(folder, 'roles.json')
    await writeFile(
      file,
      JSON.stringify({
        bots: {
          bot: {
            runs: [],
            suggestions: [],
            tidyUp: { runs: [{ sessionId: 'tidy', startedAt: 10, endedAt: 20 }] },
            homeSummary: {
              runs: [{ sessionId: 'latest-summary', startedAt: 30, endedAt: 40 }],
              pastSessionIds: ['older-summary']
            }
          }
        }
      })
    )
    const store = new BotLookAroundStore(
      lookAroundFileIo(() => file),
      () => {}
    )
    const protectedRun = (sessionId: string) =>
      isProtectedBackgroundRun(
        store,
        'bot',
        {
          sessionId,
          conversationName: 'Home context summary',
          conversationNameSource: 'user'
        },
        [sessionId]
      )
    expect(protectedRun('latest-summary')).toBe(true)
    expect(protectedRun('older-summary')).toBe(false)
    expect(protectedRun('tidy')).toBe(true)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
