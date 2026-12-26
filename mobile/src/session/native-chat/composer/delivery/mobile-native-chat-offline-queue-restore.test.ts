import { inFlightKey } from './mobile-native-chat-send-key'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mobileNativeChatDraftDestination } from '../drafts/mobile-native-chat-draft-inputs'
import {
  pruneMobileNativeChatTabDrafts,
  readMobileNativeChatDraftText,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText
} from '../drafts/mobile-native-chat-draft-store'
import {
  loadMobileNativeChatDrafts,
  recordMobileNativeChatTabSessions
} from '../drafts/mobile-native-chat-draft-persistence'
import { parseSavedDrafts } from '../drafts/mobile-native-chat-saved-drafts'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import {
  queueMobileNativeChatOfflineSend,
  readMobileNativeChatOfflineSends
} from './mobile-native-chat-offline-sends'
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

function chatTab(id: string, sessionId: string) {
  return {
    type: 'agent-session',
    id,
    title: '',
    sessionId,
    agent: 'codex',
    isActive: true
  } as const
}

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
      returnMobileNativeChatInFlightSend(inFlightKey('host\0in-flight\0tab', MID_SEND))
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

      expect(
        returnMobileNativeChatInFlightSend(inFlightKey(`host\0${worktreeId}\0${TAB}`, saved))
      ).toBe(false)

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

    expect(returnMobileNativeChatInFlightSend(inFlightKey(`host\0composer\0${TAB}`, saved))).toBe(
      true
    )

    expect(readMobileNativeChatDraftText(`host\0composer\0${TAB}`)).toBe('review')
    expect(queued('composer')).toEqual([['later', 'closed']])
  })

  it.each([
    { order: 'listed-loaded', text: 'newer\n\nunsent', paused: 'closed' },
    { order: 'loaded-listed', text: 'newer\n\nunsent', paused: 'closed' },
    { order: 'typed-on-strip-listed', text: 'unsent', paused: undefined }
  ])(
    "keeps a reopened chat's unsent text and queue under its new tab: $order",
    async ({ order, text, paused }) => {
      const worktreeId = `reopened-${order}`
      const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
      const list = () =>
        pruneMobileNativeChatTabDrafts('host', worktreeId, [chatTab(TAB, 'chat')], [])
      if (order.startsWith('typed')) {
        const strip = [chatTab('old', 'chat'), chatTab('gone', 'closed-chat')]
        recordMobileNativeChatTabSessions('host', worktreeId, strip)
        setMobileNativeChatDraftText(scopeOf('old'), 'unsent', 'edit')
        queueMobileNativeChatOfflineSend(scopeOf('old'), queuedSend('waiting'))
        setMobileNativeChatDraftText(scopeOf('gone'), 'closed', 'edit')
      } else {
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
      }
      if (order.startsWith('listed')) {
        list()
      }
      await loadMobileNativeChatDrafts('host', worktreeId)
      if (order.endsWith('listed')) {
        list()
      }

      await vi.waitFor(() => expect(readMobileNativeChatDraftText(scopeOf(TAB))).toBe(text))
      expect(queued(worktreeId)).toEqual([['waiting', paused]])
      await vi.waitFor(async () => {
        const raw = await AsyncStorage.getItem(`orca:terminalDrafts:host:${worktreeId}`)
        expect([...parseSavedDrafts(JSON.parse(raw ?? 'null')).keys()]).toEqual([TAB])
      })
      expect(await storedQueue(worktreeId)).toEqual(['waiting'])
    }
  )
})
