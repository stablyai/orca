import { inFlightKey } from './mobile-native-chat-send-key'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { returnMobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-draft-store'
import { loadMobileNativeChatDrafts } from '../drafts/mobile-native-chat-draft-persistence'
import { parseSavedDrafts } from '../drafts/mobile-native-chat-saved-drafts'
import { readMobileNativeChatOfflineSends } from './mobile-native-chat-offline-sends'
import {
  useMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineQueue
} from './use-mobile-native-chat-offline-sends'

// The saved drafts can be held mid-read, as a slow store holds them on a cold start.
const storage = vi.hoisted((): { hold: Promise<void> | null } => ({ hold: null }))

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  const memory = createInMemoryAsyncStorage()
  return {
    default: {
      ...memory,
      getItem: async (key: string) => {
        await storage.hold
        return memory.getItem(key)
      }
    }
  }
})

const TAB = 'tab'

function queuedSend(text: string) {
  return { text, skills: [], skillOrigin: null, images: [], files: [] }
}

// A structured send that was on its way when Orca closed; its answer never came.
const MID_SEND = {
  id: 'mid-send',
  kind: 'structured' as const,
  text: 'mid-send',
  normalizedText: 'mid-send',
  skills: [],
  images: [],
  files: [],
  sessionId: null,
  baselineTailMessageId: null,
  targetSelection: { agent: 'codex' }
}

async function seedQueue(worktreeId: string, texts: string[], inFlight: unknown[] = []) {
  const draft = { text: '', skills: [], images: [], files: [], inFlight }
  await AsyncStorage.setItem(
    `orca:terminalDrafts:host:${worktreeId}`,
    JSON.stringify({ chatDrafts: { [TAB]: { ...draft, queued: texts.map(queuedSend) } } })
  )
}

async function storedQueue(worktreeId: string): Promise<string[]> {
  const raw = await AsyncStorage.getItem(`orca:terminalDrafts:host:${worktreeId}`)
  const queued = parseSavedDrafts(JSON.parse(raw ?? 'null')).get(TAB)?.queued ?? []
  return queued.map(({ text }) => text)
}

describe('restoring the offline queue after a restart', () => {
  let renderer: ReactTestRenderer | null = null
  let queue: MobileNativeChatOfflineQueue | null = null

  function Harness({ scope }: { scope: string }) {
    queue = useMobileNativeChatOfflineQueue({
      scope,
      inputLockReason: 'disconnected',
      held: false,
      send: async () => false
    })
    return null
  }

  async function sendOffline(worktreeId: string, text: string): Promise<void> {
    const scope = `host\0${worktreeId}\0${TAB}`
    await act(async () => {
      renderer = create(createElement(Harness, { scope }))
    })
    await act(async () => {
      await queue?.send(text)
    })
  }

  function queued(worktreeId: string): [string, string | undefined][] {
    return readMobileNativeChatOfflineSends(`host\0${worktreeId}\0${TAB}`).map(
      ({ text, paused }) => [text, paused]
    )
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    queue = null
    storage.hold = null
  })

  it('keeps a saved message when another is queued before the saved drafts load', async () => {
    await seedQueue('race', ['first'])
    let release = () => {}
    storage.hold = new Promise<void>((resolve) => (release = resolve))
    const loading = loadMobileNativeChatDrafts('host', 'race')

    await sendOffline('race', 'second')
    release()
    await act(async () => {
      await loading
    })
    await loadMobileNativeChatDrafts('host', 'race')

    expect(queued('race')).toEqual([
      ['first', 'closed'],
      ['second', undefined]
    ])
    await vi.waitFor(async () => expect(await storedQueue('race')).toEqual(['first', 'second']))
  })

  it('keeps a send that was on its way at the close ahead of the restored queue', async () => {
    await seedQueue('in-flight', ['first', 'then'], [MID_SEND])
    let release = () => {}
    storage.hold = new Promise<void>((resolve) => (release = resolve))
    const loading = loadMobileNativeChatDrafts('host', 'in-flight')

    await sendOffline('in-flight', 'second')
    release()
    await act(async () => {
      await loading
    })
    act(() => returnMobileNativeChatInFlightSend(inFlightKey('host\0in-flight\0tab', MID_SEND)))

    expect(queued('in-flight')).toEqual([
      ['mid-send', 'failed'],
      ['first', 'closed'],
      ['then', 'closed'],
      ['second', undefined]
    ])
  })

  it('restores a saved message ahead of a later one when the load lands first', async () => {
    await seedQueue('loaded', ['first'])
    await loadMobileNativeChatDrafts('host', 'loaded')

    await sendOffline('loaded', 'second')

    expect(queued('loaded')).toEqual([
      ['first', 'closed'],
      ['second', undefined]
    ])
    await vi.waitFor(async () => expect(await storedQueue('loaded')).toEqual(['first', 'second']))
  })
})
