import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createBotIdleShutdown } from './bot-idle-shutdown'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub of the fields the policy reads.
const asBot = (fields: Partial<Bot>) => ({ id: 'b1', folderWorkspaceId: 'fw-1', ...fields }) as Bot

function rig(bot: Bot, openItems: number, homeOf = 'fw-1') {
  const asked: string[][] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub of the runtime the policy reads.
  const runtime = {
    parts: {
      bots: {
        records: { list: () => [bot] },
        botItems: {
          existingStore: async () => ({
            openInChats: async (_botId: string, chatIds: string[]) => {
              asked.push(chatIds)
              return { total: openItems }
            }
          })
        }
      }
    }
  } as unknown as OrcaRuntimeService
  const shutdown = createBotIdleShutdown(runtime, () => folderWorkspaceKey(homeOf))
  return { shutdown, asked }
}

describe('bot idle shutdown', () => {
  it("names the bot's own window for a chat in its home, and none for any other chat", () => {
    const own = rig(asBot({ chatIdleStopMinutes: 10 }), 0)
    expect(own.shutdown.idleMsFor('chat-1')).toBe(600_000)
    const never = rig(asBot({ chatIdleStopMinutes: 0 }), 0)
    expect(never.shutdown.idleMsFor('chat-1')).toBeNull()
    const unset = rig(asBot({}), 0)
    expect(unset.shutdown.idleMsFor('chat-1')).toBeUndefined()
    const elsewhere = rig(asBot({ chatIdleStopMinutes: 10 }), 0, 'fw-other')
    expect(elsewhere.shutdown.idleMsFor('chat-1')).toBeUndefined()
  })

  it('holds a bot chat that has an open item, and releases one that has none', async () => {
    const open = rig(asBot({}), 1)
    expect(await open.shutdown.holdsOpenWork('chat-1')).toBe(true)
    expect(open.asked[0]).toContain('chat-1')
    const none = rig(asBot({}), 0)
    expect(await none.shutdown.holdsOpenWork('chat-1')).toBe(false)
  })

  it('holds nothing for a chat outside any bot home', async () => {
    const outside = rig(asBot({}), 5, 'fw-other')
    expect(await outside.shutdown.holdsOpenWork('chat-1')).toBe(false)
    expect(outside.asked).toEqual([])
  })
})
