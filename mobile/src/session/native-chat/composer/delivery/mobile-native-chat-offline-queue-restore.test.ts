import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mobileNativeChatDraftDestination } from '../drafts/mobile-native-chat-draft-inputs'
import {
  pruneMobileNativeChatTabDrafts,
  readMobileNativeChatDraftText,
  returnMobileNativeChatInFlightSend
} from '../drafts/mobile-native-chat-draft-store'
import { loadMobileNativeChatDrafts } from '../drafts/mobile-native-chat-draft-persistence'
import { parseSavedDrafts } from '../drafts/mobile-native-chat-saved-drafts'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { readMobileNativeChatOfflineSends } from './mobile-native-chat-offline-sends'
import {
  beginMobileNativeChatInFlightSend,
  readMobileNativeChatInFlightSend,
  retireMobileNativeChatInFlightSends
} from './mobile-native-chat-in-flight-sends'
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
  kind: 'structured',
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

/** The saved copy of a 'review' send Orca closed on, forgotten here as a restart forgets it. */
function cutOffMidSend(worktreeId: string, intent: MobileNativeChatSendIntent) {
  const scope = `host\0${worktreeId}\0${TAB}`
  const id = beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination: mobileNativeChatDraftDestination(scope),
      draftEditGeneration: 0,
      pendingKey: null,
      normalizedText: 'review',
      boundary: { afterMessageId: null, afterMessageTimestamp: null },
      sentAt: 0
    },
    'structured',
    'review',
    { intent }
  )!
  const { send } = readMobileNativeChatInFlightSend(id)!
  retireMobileNativeChatInFlightSends(scope)
  return send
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
    act(() => {
      returnMobileNativeChatInFlightSend(MID_SEND.id)
    })

    expect(queued('in-flight')).toEqual([
      ['mid-send', 'failed'],
      ['first', 'closed'],
      ['then', 'closed'],
      ['second', undefined]
    ])
  })

  it.each([{ alternate: true }, { goal: true }] as const)(
    'returns a queued send cut off mid-send to the queue as %o',
    async (mode) => {
      const worktreeId = `in-flight-${Object.keys(mode)[0]}`
      const id = `queued-${worktreeId}`
      const saved = cutOffMidSend(worktreeId, { ...mode, queued: { ...queuedSend('review'), id } })
      await seedQueue(worktreeId, ['later'], [saved])
      await loadMobileNativeChatDrafts('host', worktreeId)

      expect(returnMobileNativeChatInFlightSend(id)).toBe(false)

      expect(readMobileNativeChatOfflineSends(`host\0${worktreeId}\0${TAB}`)).toMatchObject([
        { text: 'review', paused: 'failed', ...mode },
        { text: 'later', paused: 'closed' }
      ])
    }
  )

  it('returns a composer send cut off mid-send to the box, not the queue', async () => {
    const saved = cutOffMidSend('composer', { alternate: true })
    await seedQueue('composer', ['later'], [saved])
    await loadMobileNativeChatDrafts('host', 'composer')

    expect(returnMobileNativeChatInFlightSend(saved.id)).toBe(true)

    expect(readMobileNativeChatDraftText(`host\0composer\0${TAB}`)).toBe('review')
    expect(queued('composer')).toEqual([['later', 'closed']])
  })

  it.each(['before', 'after'] as const)(
    "keeps a reopened chat's unsent text and queue when its new tab is listed %s the saved drafts load",
    async (listed) => {
      const worktreeId = `reopened-${listed}`
      const draft = { skills: [], images: [], files: [], inFlight: [] }
      await AsyncStorage.setItem(
        `orca:terminalDrafts:host:${worktreeId}`,
        JSON.stringify({
          chatDrafts: {
            old: { ...draft, sessionId: 'chat', text: 'unsent', queued: [queuedSend('waiting')] },
            [TAB]: { ...draft, sessionId: 'chat', text: 'newer' },
            gone: { ...draft, sessionId: 'closed-chat', text: 'closed' }
          }
        })
      )
      const list = () =>
        pruneMobileNativeChatTabDrafts(
          'host',
          worktreeId,
          [
            {
              type: 'agent-session',
              id: TAB,
              title: '',
              sessionId: 'chat',
              agent: 'codex',
              isActive: true
            }
          ],
          []
        )
      if (listed === 'before') {
        list()
      }
      await loadMobileNativeChatDrafts('host', worktreeId)
      if (listed === 'after') {
        list()
      }

      await vi.waitFor(() =>
        expect(readMobileNativeChatDraftText(`host\0${worktreeId}\0${TAB}`)).toBe('newer\n\nunsent')
      )
      expect(queued(worktreeId)).toEqual([['waiting', 'closed']])
      await vi.waitFor(async () => {
        const raw = await AsyncStorage.getItem(`orca:terminalDrafts:host:${worktreeId}`)
        expect([...parseSavedDrafts(JSON.parse(raw ?? 'null')).keys()]).toEqual([TAB])
      })
      expect(await storedQueue(worktreeId)).toEqual(['waiting'])
    }
  )
})
