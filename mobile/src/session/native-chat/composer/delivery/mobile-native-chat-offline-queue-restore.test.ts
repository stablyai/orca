import { inFlightKey } from './mobile-native-chat-send-key'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mobileNativeChatDraftDestination,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  pruneMobileNativeChatTabDrafts,
  readMobileNativeChatDraftText,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText
} from '../drafts/mobile-native-chat-draft-store'
import {
  giveUpSavedMobileNativeChatDraft,
  loadMobileNativeChatDrafts,
  recordMobileNativeChatTabSessions
} from '../drafts/mobile-native-chat-draft-persistence'
import { isMobileNativeChatDraftUnsaved } from '../drafts/mobile-native-chat-unsaved-drafts'
import { parseSavedDrafts } from '../drafts/mobile-native-chat-saved-drafts'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { structuredSessionOperationId } from '../../agent-session/structured-session-operation-id'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import {
  dropRecordedMobileNativeChatOfflineSends,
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

// The saved drafts can be held mid-read or mid-write, as a slow store holds them.
const storage = vi.hoisted(
  (): {
    hold: Promise<void> | null
    holdWrite: Promise<void> | null
    failRead: boolean
    failWrite: boolean
    onWriteStart: (() => void) | null
  } => ({
    hold: null,
    holdWrite: null,
    failRead: false,
    failWrite: false,
    onWriteStart: null
  })
)

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  const memory = createInMemoryAsyncStorage()
  return {
    default: {
      ...memory,
      getItem: async (key: string) => {
        await storage.hold
        if (storage.failRead) {
          throw new Error('storage read failed')
        }
        return memory.getItem(key)
      },
      setItem: async (key: string, value: string) => {
        storage.onWriteStart?.()
        await storage.holdWrite
        if (storage.failWrite) {
          throw new Error('storage write failed')
        }
        return memory.setItem(key, value)
      }
    }
  }
})

const TAB = 'tab'

function randomCjk(seed: number, length: number): string {
  let state = seed >>> 0
  const chars: string[] = []
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    chars.push(String.fromCharCode(0x4e00 + (state % 20_000)))
  }
  return chars.join('')
}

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

function terminalTab(id: string, sessionId?: string): MobileSessionTab {
  const providerSession = sessionId ? { key: 'session_id' as const, id: sessionId } : undefined
  return {
    type: 'terminal',
    id,
    title: '',
    parentTabId: id,
    leafId: id,
    terminal: null,
    isActive: true,
    agentStatus: providerSession
      ? {
          state: 'done',
          prompt: '',
          updatedAt: 0,
          stateStartedAt: 0,
          stateHistory: [],
          paneKey: id,
          providerSession
        }
      : null
  }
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
    storage.holdWrite = null
    storage.failRead = false
    storage.failWrite = false
    storage.onWriteStart = null
    vi.useRealTimers()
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

  it('sends what was left in the queue by itself, but not a failed or an old message', async () => {
    const now = 1_798_000_000_000
    vi.setSystemTime(now)
    const left = {
      ...queuedSend('left'),
      clientMessageId: structuredSessionOperationId(now - 1000)
    }
    const draft = { text: '', skills: [], images: [], files: [], inFlight: [] }
    const queued = [
      { ...queuedSend('failed'), paused: 'failed' },
      left,
      { ...queuedSend('old'), clientMessageId: structuredSessionOperationId(now - 86_401_000) }
    ]
    await AsyncStorage.setItem(
      'orca:terminalDrafts:host:left',
      JSON.stringify({ chatDrafts: { [TAB]: { ...draft, queued } } })
    )
    // The computer has it already, as Home sent it: it leaves as it loads, before the chat can send it again.
    const stop = dropRecordedMobileNativeChatOfflineSends(new Set([left.clientMessageId]))
    await loadMobileNativeChatDrafts('host', 'left')
    stop()
    const scope = `host\0left\0${TAB}`
    expect(readMobileNativeChatOfflineSends(scope).map((send) => [send.text, send.paused])).toEqual(
      [
        ['failed', 'failed'],
        ['old', 'closed']
      ]
    )

    await AsyncStorage.setItem(
      'orca:terminalDrafts:host:left-2',
      JSON.stringify({ chatDrafts: { [TAB]: { ...draft, queued: [left] } } })
    )
    await loadMobileNativeChatDrafts('host', 'left-2')
    const [back] = readMobileNativeChatOfflineSends(`host\0left-2\0${TAB}`)
    expect([back?.paused, back?.clientMessageId]).toEqual([undefined, left.clientMessageId])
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

  it.each<{ label: string; mode: Pick<MobileNativeChatSendIntent, 'alternate' | 'goal'> }>([
    { label: 'plain', mode: {} },
    { label: 'alternate', mode: { alternate: true } },
    { label: 'goal', mode: { goal: true } }
  ])('returns a $label queued send cut off mid-send to the queue', async ({ label, mode }) => {
    const worktreeId = `in-flight-${label}`
    const scope = `host\0${worktreeId}\0${TAB}`
    const id = `queued-${label}`
    const saved = cutOffMidSend(worktreeId, {
      ...mode,
      fromOfflineQueue: true,
      queued: { ...queuedSend('review'), id }
    })
    await seedQueue(worktreeId, ['later'], [saved])
    await loadMobileNativeChatDrafts('host', worktreeId)

    expect(returnMobileNativeChatInFlightSend(inFlightKey(scope, saved))).toBe(false)

    expect(readMobileNativeChatOfflineSends(scope)).toMatchObject([
      { text: 'review', paused: 'failed', ...mode },
      { text: 'later', paused: 'closed' }
    ])
    expect(readMobileNativeChatDraftText(scope)).toBe('')
  })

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
      queueMobileNativeChatOfflineSend(scopeOf(TAB), queuedSend('later'))
      if (order.startsWith('listed')) {
        list()
      }
      await loadMobileNativeChatDrafts('host', worktreeId)
      if (order.endsWith('listed')) {
        list()
      }

      await vi.waitFor(() => expect(readMobileNativeChatDraftText(scopeOf(TAB))).toBe(text))
      expect(queued(worktreeId)).toEqual([
        ['waiting', paused],
        ['later', undefined]
      ])
      await vi.waitFor(async () => {
        const raw = await AsyncStorage.getItem(`orca:terminalDrafts:host:${worktreeId}`)
        const saved = parseSavedDrafts(JSON.parse(raw ?? 'null'))
        expect([...saved.keys()].sort()).toEqual(['gone', TAB])
        expect(saved.get('gone')?.text).toBe('closed')
      })
      expect(await storedQueue(worktreeId)).toEqual(['waiting', 'later'])
    }
  )

  it('keeps a reopened saved draft over a smaller expanded sibling when a write settles during the move', async () => {
    const worktreeId = 'reopened-pending-write'
    const key = `orca:terminalDrafts:host:${worktreeId}`
    const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
    const savedText = randomCjk(1, 12_000)
    const expandedSibling = randomCjk(2, 10_000)
    const baseDraft = { skills: [], images: [], files: [], inFlight: [] }
    await AsyncStorage.setItem(
      key,
      JSON.stringify({
        chatDrafts: {
          old: { ...baseDraft, sessionId: 'chat', text: savedText },
          sibling: { ...baseDraft, sessionId: 'sibling-chat', text: 'short' }
        }
      })
    )
    await loadMobileNativeChatDrafts('host', worktreeId)

    let releaseWrite = () => {}
    storage.holdWrite = new Promise<void>((resolve) => (releaseWrite = resolve))
    let markWriteStarted = () => {}
    const writeStarted = new Promise<void>((resolve) => (markWriteStarted = resolve))
    storage.onWriteStart = () => {
      storage.onWriteStart = null
      markWriteStarted()
    }
    // Start a write that captures `old` before the tab reopens under `TAB`.
    updateMobileNativeChatDraftInputs(scopeOf('sibling'), (held) => ({
      ...held,
      images: [{ id: 'img-1', path: '/tmp/photo.png', previewUri: '/tmp/photo.png' }]
    }))
    await writeStarted

    pruneMobileNativeChatTabDrafts(
      'host',
      worktreeId,
      [chatTab(TAB, 'chat'), chatTab('sibling', 'sibling-chat')],
      []
    )
    setMobileNativeChatDraftText(scopeOf('sibling'), expandedSibling, 'edit')

    storage.holdWrite = null
    releaseWrite()

    await vi.waitFor(async () => {
      const raw = await AsyncStorage.getItem(key)
      const saved = parseSavedDrafts(JSON.parse(raw ?? 'null'))
      expect(saved.get(TAB)?.text).toBe(savedText)
      expect(saved.get('sibling')?.text).toBe('short')
      expect(saved.get('sibling')?.images).toEqual([{ path: '/tmp/photo.png' }])
    })
  })

  it('keeps a new draft that fits on its own over a stale fallback of an expanded over-cap draft and flags unsaved drafts', async () => {
    const worktreeId = 'new-draft-over-stale-fallback'
    const key = `orca:terminalDrafts:host:${worktreeId}`
    const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
    const savedA = randomCjk(11, 10_000)
    const expandedA = randomCjk(12, 18_000)
    const newB = randomCjk(13, 10_000)
    const baseDraft = { skills: [], images: [], files: [], inFlight: [] }
    await AsyncStorage.setItem(
      key,
      JSON.stringify({
        chatDrafts: {
          'chat-a': { ...baseDraft, sessionId: 'session-a', text: savedA }
        }
      })
    )
    await loadMobileNativeChatDrafts('host', worktreeId)
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-a'))).toBe(false)

    // Edit A so it grows past the cap on its own: fallback A stays saved until a live draft competes, and A is flagged unsaved.
    setMobileNativeChatDraftText(scopeOf('chat-a'), expandedA, 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-a'))).toBe(true))
    expect(
      parseSavedDrafts(JSON.parse((await AsyncStorage.getItem(key)) ?? 'null')).get('chat-a')?.text
    ).toBe(savedA)

    // Typing a new draft B that fits only on its own wins over stale fallback A.
    const beforeB = await AsyncStorage.getItem(key)
    setMobileNativeChatDraftText(scopeOf('chat-b'), newB, 'edit')
    await vi.waitFor(async () => {
      const raw = await AsyncStorage.getItem(key)
      expect(raw).not.toBe(beforeB)
      const saved = parseSavedDrafts(JSON.parse(raw ?? 'null'))
      expect(saved.get('chat-b')?.text).toBe(newB)
      expect(saved.get('chat-a')).toBeUndefined()
    })
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-b'))).toBe(false)
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-a'))).toBe(true)

    // Clearing B does not resurrect the evicted stale fallback A from the tracker; A remains unsaved until shortened.
    setMobileNativeChatDraftText(scopeOf('chat-b'), '', 'edit')
    await vi.waitFor(async () => expect(await AsyncStorage.getItem(key)).toBeNull())
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-b'))).toBe(false)
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-a'))).toBe(true)

    // Shortening A lets it save cleanly and clears its unsaved notice.
    setMobileNativeChatDraftText(scopeOf('chat-a'), 'short a', 'edit')
    await vi.waitFor(async () => {
      const raw = await AsyncStorage.getItem(key)
      expect(parseSavedDrafts(JSON.parse(raw ?? 'null')).get('chat-a')?.text).toBe('short a')
    })
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-a'))).toBe(false)
  })

  it('protects an untouched saved draft over a competing new draft and flags the omitted new draft until cleared', async () => {
    const worktreeId = 'untouched-saved-flags-omitted-new'
    const key = `orca:terminalDrafts:host:${worktreeId}`
    const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
    const untouchedT = randomCjk(21, 12_000)
    const newB = randomCjk(22, 10_000)
    const baseDraft = { skills: [], images: [], files: [], inFlight: [] }
    await AsyncStorage.setItem(
      key,
      JSON.stringify({
        chatDrafts: {
          'chat-t': { ...baseDraft, sessionId: 'session-t', text: untouchedT }
        }
      })
    )
    await loadMobileNativeChatDrafts('host', worktreeId)

    setMobileNativeChatDraftText(scopeOf('chat-b'), newB, 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-b'))).toBe(true))
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-t'))).toBe(false)
    const saved = parseSavedDrafts(JSON.parse((await AsyncStorage.getItem(key)) ?? 'null'))
    expect(saved.get('chat-t')?.text).toBe(untouchedT)
    expect(saved.get('chat-b')).toBeUndefined()

    setMobileNativeChatDraftText(scopeOf('chat-b'), '', 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-b'))).toBe(false))
  })

  it('rekeys unsaved state across an in-flight tab reopen and flags failed writes until a save lands', async () => {
    const worktreeId = 'unsaved-rekey-and-write-failure'
    const key = `orca:terminalDrafts:host:${worktreeId}`
    const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
    const oversized = randomCjk(31, 18_000)
    const baseDraft = { skills: [], images: [], files: [], inFlight: [] }
    await AsyncStorage.setItem(
      key,
      JSON.stringify({
        chatDrafts: {
          old: { ...baseDraft, sessionId: 'chat-reopen', text: 'saved before reopen' }
        }
      })
    )
    await loadMobileNativeChatDrafts('host', worktreeId)
    recordMobileNativeChatTabSessions('host', worktreeId, [chatTab('old', 'chat-reopen')])

    let releaseWrite = () => {}
    storage.holdWrite = new Promise<void>((resolve) => (releaseWrite = resolve))
    let markWriteStarted = () => {}
    const writeStarted = new Promise<void>((resolve) => (markWriteStarted = resolve))
    storage.onWriteStart = () => {
      storage.onWriteStart = null
      markWriteStarted()
    }
    setMobileNativeChatDraftText(scopeOf('old'), oversized, 'edit')
    await writeStarted

    // Reopen under TAB while the over-cap write for `old` is still in flight.
    pruneMobileNativeChatTabDrafts('host', worktreeId, [chatTab(TAB, 'chat-reopen')], [])
    storage.holdWrite = null
    releaseWrite()

    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scopeOf(TAB))).toBe(true))
    expect(isMobileNativeChatDraftUnsaved(scopeOf('old'))).toBe(false)

    // Save a fitting draft first so unsaved transitions false -> true on a rejected write, then back to false on recovery.
    setMobileNativeChatDraftText(scopeOf(TAB), 'saved draft', 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scopeOf(TAB))).toBe(false))

    storage.failWrite = true
    let markFailedAttempt = () => {}
    const failedAttempt = new Promise<void>((resolve) => (markFailedAttempt = resolve))
    storage.onWriteStart = () => {
      storage.onWriteStart = null
      markFailedAttempt()
    }
    setMobileNativeChatDraftText(scopeOf(TAB), 'short draft', 'edit')
    await failedAttempt
    await loadMobileNativeChatDrafts('host', worktreeId)
    expect(isMobileNativeChatDraftUnsaved(scopeOf(TAB))).toBe(true)

    storage.failWrite = false
    setMobileNativeChatDraftText(scopeOf(TAB), 'short draft!', 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scopeOf(TAB))).toBe(false))
    const saved = parseSavedDrafts(JSON.parse((await AsyncStorage.getItem(key)) ?? 'null'))
    expect(saved.get(TAB)?.text).toBe('short draft!')
  })

  it('keeps the text of a closed tab until its session is opened again, and of an open tab for itself', async () => {
    const worktreeId = 'done-then-reopened'
    const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
    const list = (...tabs: MobileSessionTab[]) => {
      recordMobileNativeChatTabSessions('host', worktreeId, tabs)
      pruneMobileNativeChatTabDrafts('host', worktreeId, tabs, [])
    }
    await loadMobileNativeChatDrafts('host', worktreeId)
    list(terminalTab('done', 'login'), terminalTab('open', 'docs'))
    queueMobileNativeChatOfflineSend(scopeOf('done'), queuedSend('deploy it'))
    setMobileNativeChatDraftText(scopeOf('done'), 'check the cookie too', 'edit')
    setMobileNativeChatDraftText(scopeOf('open'), 'for the next agent', 'edit')

    // The agent in the open tab quit, and its session is resumed beside it.
    list(terminalTab('open'), terminalTab('resumed', 'docs'))
    expect(readMobileNativeChatDraftText(scopeOf('open'))).toBe('for the next agent')
    list(terminalTab('resumed', 'docs'))
    expect(readMobileNativeChatDraftText(scopeOf('resumed'))).toBe('')

    list(terminalTab('resumed', 'docs'), terminalTab('reopened', 'login'))
    expect(readMobileNativeChatDraftText(scopeOf('reopened'))).toBe('check the cookie too')
    const [queuedAgain] = readMobileNativeChatOfflineSends(scopeOf('reopened'))
    expect([queuedAgain?.text, queuedAgain?.paused]).toEqual(['deploy it', 'closed'])
  })

  it('drops the text of a tab closed here, but keeps what is typed once the same tab is open again', async () => {
    const worktreeId = 'closed-here-then-listed-again'
    const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
    const list = (...tabs: MobileSessionTab[]) => {
      recordMobileNativeChatTabSessions('host', worktreeId, tabs)
      pruneMobileNativeChatTabDrafts('host', worktreeId, tabs, [])
    }
    const other = terminalTab('other', 'docs')
    const closing = terminalTab('closing', 'login')
    await loadMobileNativeChatDrafts('host', worktreeId)
    list(other, closing)
    setMobileNativeChatDraftText(scopeOf('closing'), 'thrown away', 'edit')
    expect(giveUpSavedMobileNativeChatDraft(scopeOf('closing'), true)).toBe(false)
    // Sent before the close reached the computer.
    list(other, closing)
    list(other)
    list(other, terminalTab('second', 'login'))
    expect(readMobileNativeChatDraftText(scopeOf('second'))).toBe('')

    list(other, closing)
    setMobileNativeChatDraftText(scopeOf('closing'), 'typed after', 'edit')
    list(other)
    list(other, terminalTab('third', 'login'))
    expect(readMobileNativeChatDraftText(scopeOf('third'))).toBe('typed after')
  })

  it('gives up the text of closed chats, oldest first, but not their queue, before that of an open one in a full store', async () => {
    const worktreeId = 'closed-in-a-full-store'
    const words = { skills: [], images: [], files: [], inFlight: [] }
    const waiting = (closedAt: number, seed: number) => ({
      ...words,
      sessionId: `chat-${seed}`,
      closedAt,
      text: randomCjk(seed, 6_500)
    })
    await AsyncStorage.setItem(
      `orca:terminalDrafts:host:${worktreeId}`,
      JSON.stringify({
        chatDrafts: {
          older: { ...waiting(4e12, 41), queued: [queuedSend('deploy it')] },
          newer: waiting(4e12 + 1, 42)
        }
      })
    )
    await loadMobileNativeChatDrafts('host', worktreeId)
    const tabs = [chatTab(TAB, 'open')]
    recordMobileNativeChatTabSessions('host', worktreeId, tabs)
    pruneMobileNativeChatTabDrafts('host', worktreeId, tabs, [])
    const typed = randomCjk(43, 6_500)
    setMobileNativeChatDraftText(`host\0${worktreeId}\0${TAB}`, typed, 'edit')
    const savedTabs = async () => {
      const raw = await AsyncStorage.getItem(`orca:terminalDrafts:host:${worktreeId}`)
      return parseSavedDrafts(JSON.parse(raw ?? 'null'))
    }
    await vi.waitFor(async () => expect((await savedTabs()).get(TAB)?.text).toBe(typed))
    const saved = await savedTabs()
    expect([...saved.keys()].sort()).toEqual(['newer', 'older', TAB])
    expect(saved.get('older')).toMatchObject({ text: '', closedAt: 4e12, sessionId: 'chat-41' })
    expect(saved.get('older')?.queued?.map(({ text }) => text)).toEqual(['deploy it'])
  })

  it('preserves a saved offline queued send when stale composer text yields to a new sibling draft', async () => {
    const worktreeId = 'preserve-queued-when-text-yields'
    const key = `orca:terminalDrafts:host:${worktreeId}`
    const scopeOf = (id: string) => `host\0${worktreeId}\0${id}`
    const savedA = randomCjk(41, 10_000)
    const expandedA = randomCjk(42, 18_000)
    const newB = randomCjk(43, 10_000)
    const baseDraft = { skills: [], images: [], files: [], inFlight: [] }
    await AsyncStorage.setItem(
      key,
      JSON.stringify({
        chatDrafts: {
          'chat-a': {
            ...baseDraft,
            sessionId: 'session-a',
            text: savedA,
            queued: [queuedSend('already queued offline')]
          }
        }
      })
    )
    await loadMobileNativeChatDrafts('host', worktreeId)

    setMobileNativeChatDraftText(scopeOf('chat-a'), expandedA, 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-a'))).toBe(true))
    // Without a competing sibling draft, both the prior saved composer text and queued send remain persisted.
    const beforeSibling = parseSavedDrafts(JSON.parse((await AsyncStorage.getItem(key)) ?? 'null'))
    expect(beforeSibling.get('chat-a')?.text).toBe(savedA)
    expect(beforeSibling.get('chat-a')?.queued?.map(({ text }) => text)).toEqual([
      'already queued offline'
    ])

    const beforeB = await AsyncStorage.getItem(key)
    setMobileNativeChatDraftText(scopeOf('chat-b'), newB, 'edit')
    await vi.waitFor(async () => {
      const raw = await AsyncStorage.getItem(key)
      expect(raw).not.toBe(beforeB)
      const saved = parseSavedDrafts(JSON.parse(raw ?? 'null'))
      expect(saved.get('chat-b')?.text).toBe(newB)
      expect(saved.get('chat-a')?.text).toBe('')
      expect(saved.get('chat-a')?.queued?.map(({ text }) => text)).toEqual([
        'already queued offline'
      ])
    })
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-b'))).toBe(false)
    expect(isMobileNativeChatDraftUnsaved(scopeOf('chat-a'))).toBe(true)
  })

  it('flags a typed draft as unsaved when the initial storage read fails and clears it when cleared', async () => {
    const worktreeId = 'initial-read-failure-warns'
    const scope = `host\0${worktreeId}\0${TAB}`
    storage.failRead = true
    expect(await loadMobileNativeChatDrafts('host', worktreeId)).toBe(false)
    expect(isMobileNativeChatDraftUnsaved(scope)).toBe(false)

    setMobileNativeChatDraftText(scope, 'draft blocked by failed read', 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scope)).toBe(true))

    setMobileNativeChatDraftText(scope, '', 'edit')
    await vi.waitFor(() => expect(isMobileNativeChatDraftUnsaved(scope)).toBe(false))
  })
})
