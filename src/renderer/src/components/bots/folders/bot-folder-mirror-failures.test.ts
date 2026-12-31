// @vitest-environment happy-dom
import { setImmediate } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { botFolderHandoffKeys, type BotFolderMirror } from '#shared/bots/folders/bot-folder-mirror'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { readBotFolderHandoff, snapshotBotFolderHandoff } from './bot-folder-handoff'
import {
  foldsBeforeLaterClicks,
  installBotFolderMirror,
  readBotFolders,
  toggleBotFolder,
  unfoldBotFolder
} from './bot-folder-storage'

const continuous = [1, 2, 30, 31, 64].map((length) => ({
  name: `${length} consecutive failures`,
  count: 64,
  fails: (step: number) => step < length,
  second: 0
}))
it.each([
  ...continuous,
  { name: 'an unanswered initial publication', count: 64, fails: undefined, second: 0 },
  { name: 'one recovery', count: 68, fails: (i: number) => i >= 2 && i < 33, second: 2 },
  {
    name: 'rejected preview after two successes',
    count: 68,
    fails: (i: number) => i >= 3 && i < 37,
    second: 3
  },
  {
    name: '31 separate outages',
    count: 95,
    fails: (i: number) => i % 2 === 0 && i <= 60,
    second: 60
  }
])('keeps the departure fold across $name', async ({ count, fails, second }) => {
  let now = 100
  const pending = fails ? undefined : Promise.withResolvers<void>()
  let reject = false
  let groups: string[] = []
  vi.stubGlobal('performance', { timeOrigin: 0, now: () => now })
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_: string, run: () => boolean) => {
        if (second === 3) {
          await Promise.resolve()
        }
        return run()
      }
    }
  })
  vi.stubGlobal('api', {
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) => {
        if (reject) {
          throw new Error('Mirror unavailable')
        }
        groups = botFolderHandoffKeys(botSidebarFolders)
        return pending?.promise
      }
    }
  })
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [{ id: 'team', name: 'Team', keys: ['local/out', 'local/here'], folded: true }]
    })
  )
  const stop = installBotFolderMirror()
  try {
    await setImmediate()
    reject = !!fails
    unfoldBotFolder('local/here', () => true)
    await setImmediate()
    expect(readBotFolders()[0]?.folded).toBe(false)
    const source = { collapsedGroups: groups, botChatFolds: {} }
    expect(source.collapsedGroups).toEqual(['bot-folder:team'])
    let later = source
    for (let i = 1; i <= count; i++) {
      reject = fails?.(i) ?? false
      now += 10
      toggleBotFolder(readBotFolders()[0]!)
      await setImmediate()
      if (i === second) {
        later = { collapsedGroups: groups, botChatFolds: {} }
      }
    }
    if (second) {
      const id = `mirror:2:${105 + second * 10}`
      expect(foldsBeforeLaterClicks(id, later).get('team')).toBe(second === 3)
    }
    const move = 'mirror:1:105'
    const earlier = foldsBeforeLaterClicks(move, source)
    expect(earlier.get('team')).toBe(false)
    const folders = readBotFolders()
    snapshotBotFolderHandoff(move, new Set(['team']), ['out'], [], { folders, earlier })
    expect(readBotFolderHandoff(move, folders).get('team')).toBe(false)
  } finally {
    pending?.resolve()
    await setImmediate()
    stop()
    vi.unstubAllGlobals()
    snapshotBotFolderHandoff(undefined)
    localStorage.removeItem(BOT_FOLDER_KEY)
  }
})
