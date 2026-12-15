import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({
  read: vi.fn<(key: string) => Promise<string | null>>(),
  persist: vi.fn<(key: string, value: string | null) => Promise<void>>(),
  mirroredListeners: new Set<(value: string | null, source: 'persisted' | 'page') => void>()
}))

vi.mock('../../../../storage/mirrored-storage-keys', () => ({
  readMirroredKeyOrStore: storage.read,
  persistMirrored: storage.persist,
  subscribeMirroredKey: (
    _key: string,
    listener: (value: string | null, source: 'persisted' | 'page') => void
  ) => {
    storage.mirroredListeners.add(listener)
    return () => {
      storage.mirroredListeners.delete(listener)
    }
  }
}))

import {
  recordMobileNativeChatRecentMention,
  resetMobileNativeChatRecentMentionsForTests,
  useMobileNativeChatRecentMentions
} from './mobile-native-chat-recent-mentions'

let renderer: ReactTestRenderer | undefined

function mountReader(): { current: () => readonly string[] } {
  let latest: readonly string[] = []
  function Probe() {
    latest = useMobileNativeChatRecentMentions()
    return null
  }
  act(() => {
    renderer = create(createElement(Probe))
  })
  return { current: () => latest }
}

beforeEach(() => {
  resetMobileNativeChatRecentMentionsForTests()
  storage.read.mockReset()
  storage.persist.mockReset()
  storage.read.mockResolvedValue(null)
  storage.persist.mockResolvedValue(undefined)
})

afterEach(() => {
  if (renderer) {
    act(() => renderer?.unmount())
    renderer = undefined
  }
})

describe('mobile-native-chat-recent-mentions', () => {
  it('preserves early picks ahead of late hydration, deduped and capped at 5', async () => {
    let resolveRead!: (value: string | null) => void
    storage.read.mockReturnValue(
      new Promise<string | null>((resolve) => {
        resolveRead = resolve
      })
    )

    const reader = mountReader()
    expect(reader.current()).toEqual([])

    act(() => {
      recordMobileNativeChatRecentMention('host-a\0b1')
      recordMobileNativeChatRecentMention('host-a\0b2')
    })
    expect(reader.current()).toEqual(['host-a\0b2', 'host-a\0b1'])

    await act(async () => {
      resolveRead(
        JSON.stringify(['host-a\0b3', 'host-a\0b1', 'host-a\0b4', 'host-a\0b5', 'host-a\0b6'])
      )
      await Promise.resolve()
    })

    expect(reader.current()).toEqual([
      'host-a\0b2',
      'host-a\0b1',
      'host-a\0b3',
      'host-a\0b4',
      'host-a\0b5'
    ])
    expect(storage.persist).toHaveBeenLastCalledWith(
      'orca:nativeChat:recentMentions',
      JSON.stringify(['host-a\0b2', 'host-a\0b1', 'host-a\0b3', 'host-a\0b4', 'host-a\0b5'])
    )
  })

  it('dedups, moves re-picked entries to front, and caps at 5', async () => {
    const reader = mountReader()
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      for (const id of ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']) {
        recordMobileNativeChatRecentMention(`h1\0${id}`)
      }
    })
    expect(reader.current()).toEqual(['h1\0b6', 'h1\0b5', 'h1\0b4', 'h1\0b3', 'h1\0b2'])

    act(() => {
      recordMobileNativeChatRecentMention('h1\0b4')
    })
    expect(reader.current()).toEqual(['h1\0b4', 'h1\0b6', 'h1\0b5', 'h1\0b3', 'h1\0b2'])

    const callsBeforeRepeat = storage.persist.mock.calls.length
    act(() => {
      recordMobileNativeChatRecentMention('h1\0b4')
    })
    expect(storage.persist).toHaveBeenCalledTimes(callsBeforeRepeat)
  })

  it('keeps in-memory order when storage read and write fail', async () => {
    storage.read.mockRejectedValue(new Error('read failed'))
    storage.persist.mockRejectedValue(new Error('write failed'))

    const reader = mountReader()
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      recordMobileNativeChatRecentMention('h1\0alpha')
      recordMobileNativeChatRecentMention('h1\0beta')
    })

    expect(reader.current()).toEqual(['h1\0beta', 'h1\0alpha'])
  })

  it('adopts external page mirrored-key updates before a subsequent local pick', async () => {
    const reader = mountReader()
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      for (const listener of storage.mirroredListeners) {
        listener(JSON.stringify(['h1\0page-bot']), 'page')
      }
    })
    expect(reader.current()).toEqual(['h1\0page-bot'])

    act(() => {
      recordMobileNativeChatRecentMention('h1\0native-bot')
    })
    expect(reader.current()).toEqual(['h1\0native-bot', 'h1\0page-bot'])
    expect(storage.persist).toHaveBeenLastCalledWith(
      'orca:nativeChat:recentMentions',
      JSON.stringify(['h1\0native-bot', 'h1\0page-bot'])
    )
  })
})
