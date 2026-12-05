// The home's end note is the only carrier of a first-run end the store could not take, so a
// malformed one must read as none rather than as another bot's (#52596).
import { describe, expect, it } from 'vitest'
import type { BotHomeFilesystem } from './bot-home'
import { readBotFirstRunEndNote } from './bot-first-run-end-note'

const readNote = (text: string | null): Promise<string | null> => {
  const fs: Pick<BotHomeFilesystem, 'readText'> = { readText: async () => text }
  return readBotFirstRunEndNote(fs, '/bots/scout')
}

describe('a bot home first-run end note', () => {
  it('reads none when the home carries no note or a broken one', async () => {
    await expect(readNote(null)).resolves.toBeNull()
    await expect(readNote('{')).resolves.toBeNull()
    await expect(readNote('')).resolves.toBeNull()
  })

  it('reads the bot the note names, and none for a note without a bot id', async () => {
    await expect(readNote('{"botId": "bot-1"}\n')).resolves.toBe('bot-1')
    await expect(readNote('{"botId": 7}\n')).resolves.toBeNull()
    await expect(readNote('{"name": "scout"}\n')).resolves.toBeNull()
  })
})
