import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  botMemoryHistoryFiles,
  createBotMemoryHistory
} from '../bots/soul-memory/bot-memory-history'
import { finishDesktopRuntime } from './desktop-runtime-shutdown'

it('keeps the last bot memory row on disk when the desktop core stops', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-memory-'))
  const files = botMemoryHistoryFiles(() => folder)
  const pending = Promise.withResolvers<void>()
  const history = createBotMemoryHistory({
    ...files,
    async write(botId, text) {
      await pending.promise
      await files.write(botId, text)
    }
  })
  const historySettled = () => {
    pending.resolve()
    return history.settled()
  }
  try {
    void history.append(
      'scout',
      { kind: 'owner' },
      {
        added: [{ line: 'Remember the blue folder', after: null }],
        removed: []
      }
    )
    await finishDesktopRuntime({
      parts: { bots: { records: { memory: { historySettled } } } },
      disposeSkillUploadSessions: async () => {}
    })
    expect(await files.read('scout')).toContain('Remember the blue folder')
  } finally {
    pending.resolve()
    await history.settled()
    await rm(folder, { recursive: true, force: true })
  }
})
