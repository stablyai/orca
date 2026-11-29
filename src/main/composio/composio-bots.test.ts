import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ComposioBots } from './composio-bots'
import { ComposioCleanup } from './composio-cleanup'

describe('ComposioBots', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("never fails a delete's cleanup when the key store can't be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-composio-cleanup-'))
    dirs.push(dir)
    const bots = new ComposioBots({
      keys: {
        read: () => {
          throw new Error('key store locked')
        },
        save: () => undefined,
        clear: () => undefined
      },
      cliOf: async () => {
        throw new Error('no tools')
      },
      botIds: () => [],
      onChange: () => undefined,
      cleanup: new ComposioCleanup(join(dir, 'cleanup.json'))
    })
    await expect(bots.forget('bot-1')).resolves.toBeUndefined()
    await expect(bots.drainCleanup()).resolves.toBeUndefined()
  })
})
