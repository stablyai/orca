import { describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { setBotHostListing } from './bot-catalog-snapshot'
import {
  publishBotGroups,
  readBotGroups,
  subscribeToBotGroupChanges
} from './bot-group-catalog-snapshot'

function makeGroup(roomLatestAt?: Record<string, number>): BotGroup {
  return {
    id: 'group-1',
    name: 'Group One',
    hostId: 'local',
    revision: 1,
    folder: 'group-1',
    folderWorkspaceId: 'folder-group-1',
    createdAt: 100,
    latest: { authorName: 'Alpha', text: 'Latest text', at: 500 },
    members: [{ botId: 'bot-a', sessionId: 'bot-group-member-a' }],
    threads: [
      {
        id: 'thread-1',
        createdAt: 200,
        title: 'Thread 1',
        members: [{ botId: 'bot-a', sessionId: 'bot-group-member-t1' }]
      }
    ],
    replyMode: { kind: 'mentions' },
    ...(roomLatestAt ? { roomLatestAt } : {})
  }
}

describe('bot-group-catalog-snapshot roomLatestAt equality', () => {
  it('updates snapshot and notifies subscribers when only roomLatestAt changes, and skips deeply equal publishes', () => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBotGroups([makeGroup({ '': 300, 'thread-1': 500 })])

    const onChange = vi.fn()
    const unsubscribe = subscribeToBotGroupChanges(onChange)
    try {
      // Deeply equal roomLatestAt with identical fields must not notify or replace snapshot.
      const before = readBotGroups()
      publishBotGroups([makeGroup({ '': 300, 'thread-1': 500 })])
      expect(onChange).not.toHaveBeenCalled()
      expect(readBotGroups()).toBe(before)

      // Changing only roomLatestAt (while latest and all other fields stay identical) must notify.
      publishBotGroups([makeGroup({ '': 400, 'thread-1': 500 })])
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(readBotGroups()[0]?.roomLatestAt).toEqual({ '': 400, 'thread-1': 500 })

      // Adding a room entry in roomLatestAt also notifies.
      publishBotGroups([makeGroup({ '': 400, 'thread-1': 500, 'thread-2': 600 })])
      expect(onChange).toHaveBeenCalledTimes(2)
      expect(readBotGroups()[0]?.roomLatestAt).toEqual({
        '': 400,
        'thread-1': 500,
        'thread-2': 600
      })

      // Clearing roomLatestAt to undefined also notifies.
      publishBotGroups([makeGroup(undefined)])
      expect(onChange).toHaveBeenCalledTimes(3)
      expect(readBotGroups()[0]?.roomLatestAt).toBeUndefined()
    } finally {
      unsubscribe()
    }
  })
})
