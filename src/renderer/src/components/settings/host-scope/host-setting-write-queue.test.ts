import { expect, it } from 'vitest'
import { updateLatestHostSetting } from './host-setting-write-queue'

it.each(['local', 'server'])(
  'preserves sibling provider lists and interval when stale %s controls save concurrently',
  async (environmentId) => {
    let stored = { codex: ['old-codex'], claude: ['old-claude'], checkIntervalMinutes: 1 }
    const writeStarted = Promise.withResolvers<void>()
    const releaseWrite = Promise.withResolvers<void>()
    const first = updateLatestHostSetting({
      environmentId,
      settingKey: 'fallback',
      read: async () => structuredClone(stored),
      update: (current) => ({ ...current, claude: ['new-claude'], checkIntervalMinutes: 5 }),
      write: async (value) => {
        writeStarted.resolve()
        await releaseWrite.promise
        stored = value
      }
    })
    await writeStarted.promise
    const second = updateLatestHostSetting({
      environmentId,
      settingKey: 'fallback',
      read: async () => structuredClone(stored),
      update: (current) => ({ ...current, codex: ['new-codex'] }),
      write: async (value) => {
        stored = value
      }
    })
    releaseWrite.resolve()
    await Promise.all([first, second])
    expect(stored).toEqual({
      codex: ['new-codex'],
      claude: ['new-claude'],
      checkIntervalMinutes: 5
    })
  }
)
