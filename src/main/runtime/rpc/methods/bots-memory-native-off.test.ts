// Turning off a bot's native memory hides MEMORY.md from it; writes must be refused too.
import { expect, it } from 'vitest'
import { BOT_MEMORY_METHODS } from './bots-memory'

const bot = { id: 'bot-1', name: 'Scout', nativeMemory: { on: false } }

const refusedWrite = (name: string) => {
  const method = BOT_MEMORY_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the bot list and refuses before memory.
  const context = {
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => [bot],
        memory: {
          forget: () => {
            throw new Error('memory.forget called')
          },
          change: () => {
            throw new Error('memory.change called')
          },
          undo: () => {
            throw new Error('memory.undo called')
          }
        }
      }
    }
  } as unknown as Parameters<typeof method.handler>[1]
  return () => method.handler({ botId: bot.id, fact: 'fact', text: 'edit', id: 'change' }, context)
}

it('refuses native memory writes while the bot switch is off', async () => {
  for (const name of ['bots.memory.forget', 'bots.memory.edit', 'bots.memory.undo']) {
    await expect(refusedWrite(name)()).rejects.toMatchObject({
      message: 'Native memory is disabled for "Scout".',
      code: 'forbidden'
    })
  }
})
