import AsyncStorage from '@react-native-async-storage/async-storage'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalSubmission } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { parseSavedDrafts } from '../drafts/mobile-native-chat-saved-drafts'
import {
  registerSavedMobileNativeChatInFlightSends,
  claimMobileNativeChatInFlightSends
} from './mobile-native-chat-in-flight-sends'
import {
  closeMobileNativeChatTabDraft,
  returnMobileNativeChatInFlightSend,
  readMobileNativeChatDraftText,
  editMobileNativeChatDraft,
  setMobileNativeChatDraftText
} from '../drafts/mobile-native-chat-draft-store'
import {
  mobileNativeChatDraftDestination,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { moveMobileNativeChatTabDraft } from '../drafts/mobile-native-chat-draft-move'
import {
  readMobileNativeChatOfflineSends,
  restoreMobileNativeChatOfflineSends,
  savedMobileNativeChatOfflineSends
} from './mobile-native-chat-offline-sends'
import {
  useMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineQueue
} from './use-mobile-native-chat-offline-sends'

import { loadMobileNativeChatDrafts } from '../drafts/mobile-native-chat-draft-persistence'
import { clearTerminalInputHistory } from '../../../../terminal/history/terminal-input-history'
import {
  composeAnnotatedMessageText,
  createMobileNativeChatAnnotation
} from '../annotations/mobile-native-chat-annotations'
import { useMobileStructuredNativeChatSendBridge } from './use-mobile-structured-native-chat-send-bridge'
import { useMobileStructuredSends } from './use-mobile-structured-sends'
import { UNCONFIRMED_SEND_DEADLINE_MS } from './unconfirmed-send-deadlines'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const SCOPE = 'host\0worktree\0tab'
const OTHER_SCOPE = 'host\0worktree\0other-tab'
const MOVED_SCOPE = 'host\0worktree\0moved-tab'

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

async function readTerminalInputHistoryTexts(): Promise<string[]> {
  const raw = await AsyncStorage.getItem('orca:terminal-input-history')
  const parsed: unknown = JSON.parse(raw ?? '[]')
  return Array.isArray(parsed)
    ? parsed.flatMap((entry) =>
        entry && typeof entry === 'object' && 'text' in entry && typeof entry.text === 'string'
          ? [entry.text]
          : []
      )
    : []
}

describe('useMobileNativeChatOfflineQueue', () => {
  let renderer: ReactTestRenderer | null = null
  let queue: MobileNativeChatOfflineQueue | null = null
  let releasePending: (() => void) | null = null
  let pendingSend: Promise<boolean> | null = null

  function Harness({
    scope = SCOPE,
    lock,
    send,
    readTargetSelection,
    sessionId
  }: {
    scope?: string
    sessionId?: string | null
    lock: MobileNativeChatInputLockReason | null
    send: Send
    readTargetSelection?: () => { agent: string; options?: Record<string, string> } | undefined
  }) {
    queue = useMobileNativeChatOfflineQueue({
      scope,
      structuredSessionId: sessionId,
      inputLockReason: lock,
      held: false,
      send,
      readTargetSelection
    })
    return null
  }

  function structuredQueue(sent: string[], confirmRecorded: (id: string) => Promise<boolean>) {
    return function StructuredQueue({
      lock,
      submissions = []
    }: {
      lock: MobileNativeChatInputLockReason | null
      submissions?: readonly AgentJournalSubmission[]
    }) {
      const sends = useMobileStructuredSends({
        sessionKey: 'session',
        draftKey: SCOPE,
        sessionId: 'session',
        submissions,
        queuedMessages: null,
        onSendError: () => {},
        confirmRecorded
      })
      const bridge = useMobileStructuredNativeChatSendBridge({
        agent: 'codex',
        captureSendOrigin: (text) => ({
          draftKey: SCOPE,
          draftDestination: mobileNativeChatDraftDestination(SCOPE),
          draftEditGeneration: 0,
          pendingKey: `${SCOPE}\0session`,
          normalizedText: text,
          boundary: {},
          sentAt: 0
        }),
        clearDraftForSend: () => {},
        restoreRejectedDraft: () => {},
        onSendError: () => {},
        holdUnconfirmed: sends.holdUnconfirmed,
        sendStructured: async (text, _images, _deadline, _attachments, _skills, intent) => {
          sent.push(text)
          if (text === 'B') {
            return 'accepted'
          }
          const id = intent!.clientMessageId!
          sends.accept({
            clientMessageId: id,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
            queuedAt: 0
          })
          intent?.onCreated?.(id)
          return 'unknown'
        }
      })
      return createElement(Harness, {
        lock,
        send: async (text, intent) =>
          (await bridge.sendWithOutcome(
            text,
            undefined,
            undefined,
            undefined,
            undefined,
            intent
          )) !== 'rejected'
      })
    }
  }

  async function mount(
    lock: MobileNativeChatInputLockReason | null,
    send: Send,
    scope = SCOPE
  ): Promise<void> {
    await act(async () => {
      renderer = create(createElement(Harness, { scope, lock, send }))
    })
  }

  async function reconnect(send: Send, scope = SCOPE): Promise<void> {
    await act(async () => renderer?.update(createElement(Harness, { scope, lock: null, send })))
  }

  afterEach(async () => {
    act(() => renderer?.unmount())
    renderer = null
    queue = null
    await loadMobileNativeChatDrafts('host', 'worktree')
    closeMobileNativeChatTabDraft(SCOPE)
    closeMobileNativeChatTabDraft(OTHER_SCOPE)
    closeMobileNativeChatTabDraft(MOVED_SCOPE)
    await act(async () => {
      releasePending?.()
      await pendingSend
    })
    releasePending = null
    pendingSend = null
    await loadMobileNativeChatDrafts('host', 'worktree')
  })

  it.each([null, 'disconnected'] as const)(
    'keeps annotated messages out of shared terminal history with lock %s',
    async (lock) => {
      await clearTerminalInputHistory()
      await mount(lock, async () => true)
      const items = [
        createMobileNativeChatAnnotation({ quote: 'private reply', comment: 'private note' })!
      ]
      const composerText = 'my introduction'
      await act(async () => {
        await queue?.send(composeAnnotatedMessageText(composerText, items), {
          annotations: { items, composerText }
        })
        await queue?.send('ordinary message')
      })
      expect(await readTerminalInputHistoryTexts()).toEqual(['ordinary message'])
    }
  )

  it.each([null, 'disconnected'] as const)(
    'keeps recovered legacy and marked payloads private through edits with lock %s',
    async (lock) => {
      await clearTerminalInputHistory()
      await mount(lock, async () => true)
      for (const [i, entry] of [
        { text: '> lost quote\n\nlost comment' },
        { text: 'new private body', omitFromHistory: true }
      ].entries()) {
        const saved = parseSavedDrafts({
          chatDrafts: {
            tab: {
              text: '',
              inFlight: [{ ...entry, id: 'send' + i, kind: 'terminal', normalizedText: entry.text }]
            }
          }
        }).get('tab')!
        registerSavedMobileNativeChatInFlightSends(SCOPE, saved.inFlight)
        const [send] = claimMobileNativeChatInFlightSends((scope) => scope === SCOPE)
        returnMobileNativeChatInFlightSend(send.key)
        expect(readMobileNativeChatDraftText(SCOPE)).toBe(entry.text)
        editMobileNativeChatDraft(SCOPE, 'edited ' + i)
        await act(async () => {
          await queue!.send(readMobileNativeChatDraftText(SCOPE))
        })
        setMobileNativeChatDraftText(SCOPE, '')
      }
      if (lock) {
        expect(
          savedMobileNativeChatOfflineSends(SCOPE, []).map((row) => row.omitFromHistory)
        ).toEqual([true, true])
      }
      await act(async () => {
        await queue!.send('ordinary')
      })
      expect(await readTerminalInputHistoryTexts()).toEqual(['ordinary'])
    }
  )

  it('records a normal quoted message with explicit non-private provenance', async () => {
    await clearTerminalInputHistory()
    const text = '> my own example\n\nnot an annotation'
    const saved = parseSavedDrafts({
      chatDrafts: {
        tab: {
          text: '',
          inFlight: [
            { id: 'ordinary', kind: 'terminal', text, normalizedText: text, omitFromHistory: false }
          ]
        }
      }
    }).get('tab')!
    registerSavedMobileNativeChatInFlightSends(SCOPE, saved.inFlight)
    const [send] = claimMobileNativeChatInFlightSends((scope) => scope === SCOPE)
    returnMobileNativeChatInFlightSend(send.key)
    await mount(null, async () => true)
    await act(async () => {
      await queue!.send(readMobileNativeChatDraftText(SCOPE))
    })
    expect(await readTerminalInputHistoryTexts()).toEqual([text])
  })

  it('never downgrades an unreadable saved recipient to the current agent', async () => {
    const saved = parseSavedDrafts({
      chatDrafts: {
        tab: {
          text: '',
          queued: [{ text: 'private note', targetSelection: { agent: 'bad target' } }]
        }
      }
    }).get('tab')!
    restoreMobileNativeChatOfflineSends(SCOPE, saved.queued!)
    await mount(null, async () => true)
    const [row] = readMobileNativeChatOfflineSends(SCOPE)
    await act(async () => {
      expect(await queue!.sendNow(row.id)).toBe(false)
    })
    expect(savedMobileNativeChatOfflineSends(SCOPE, [])).toMatchObject([
      { text: 'private note', targetUnavailable: true }
    ])
  })

  it('refuses a recovered target in another session and sends once to the original agent', async () => {
    const targetSelection = { agent: 'codex', options: { model: 'synthetic' } }
    const received: string[] = []
    const send: Send = async (_, intent) => {
      received.push(intent?.targetSelection?.agent ?? 'wrong')
      return true
    }
    restoreMobileNativeChatOfflineSends(SCOPE, [
      {
        sessionId: 's',
        targetSelection,
        text: 'note',
        omitFromHistory: true,
        images: [],
        files: [],
        skills: [],
        skillOrigin: null
      }
    ])
    const [row] = readMobileNativeChatOfflineSends(SCOPE)
    const screen = (sessionId: string | null) =>
      createElement(Harness, {
        lock: null,
        send,
        sessionId,
        readTargetSelection: () => ({ agent: 'claude' })
      })
    await act(async () => {
      renderer = create(screen('another'))
    })
    await act(async () => {
      expect(await queue!.sendNow(row.id)).toBe(false)
    })
    await act(async () => renderer?.update(screen(null)))
    await act(async () => {
      expect(await queue!.sendNow(row.id)).toBe(false)
    })
    expect(received).toEqual([])
    expect(readMobileNativeChatOfflineSends(SCOPE)).toMatchObject([
      { targetSelection, paused: 'failed' }
    ])
    await act(async () => renderer?.update(screen('s')))
    await act(async () => {
      expect(await queue!.sendNow(row.id)).toBe(true)
    })
    expect(received).toEqual(['codex'])
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
  })

  it('pauses a queued message whose send fails and holds later sends behind it until Resume', async () => {
    const send = vi.fn<Send>().mockResolvedValue(false)
    await mount('disconnected', send)
    await act(async () => {
      await queue?.send('first')
      await queue?.send('second')
    })

    await reconnect(send)

    expect(
      readMobileNativeChatOfflineSends(SCOPE).map(({ text, paused }) => ({ text, paused }))
    ).toEqual([
      { text: 'first', paused: 'failed' },
      { text: 'second', paused: undefined }
    ])

    await act(async () => {
      await queue?.send('third')
    })

    send.mockResolvedValue(true)
    await act(async () => {
      await queue?.resume()
    })

    expect(send.mock.calls.map(([text]) => text)).toEqual(['first', 'first', 'second', 'third'])
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
  })

  it('keeps sends ordered across remounts without blocking another chat', async () => {
    const delivered: string[] = []
    const first = Promise.withResolvers<boolean>()
    pendingSend = first.promise
    releasePending = () => first.resolve(false)
    const send: Send = async (text) => {
      delivered.push(text)
      return text === 'first' ? first.promise : true
    }
    await mount('disconnected', send)
    await act(async () => {
      await queue?.send('first')
      await queue?.send('second')
    })
    await reconnect(send)
    await reconnect(send, OTHER_SCOPE)
    await act(async () => {
      await queue?.send('other')
    })
    await act(async () => renderer?.unmount())
    await mount(null, send)

    expect(delivered).toEqual(['first', 'other'])
    const [pending, later] = readMobileNativeChatOfflineSends(SCOPE)
    expect(pending.text).toBe('first')
    let resent: (boolean | undefined)[] = []
    await act(async () => {
      resent = [await queue?.sendNow(pending.id), await queue?.sendNow(later.id)]
    })
    expect(resent).toEqual([false, false])

    await act(async () => first.resolve(true))

    expect(delivered).toEqual(['first', 'other', 'second'])
    expect(queue?.sends).toEqual([])
  })

  it('keeps a later queued message behind a lost reply until the host resolves it', async () => {
    const firstCheck = Promise.withResolvers<boolean>()
    const secondCheck = Promise.withResolvers<boolean>()
    const sent: string[] = []
    let check = firstCheck.promise
    const StructuredQueue = structuredQueue(sent, () => check)

    // Time advances only to start the host lookup. Its result is delivered explicitly.
    vi.useFakeTimers()
    try {
      await act(async () => {
        renderer = create(createElement(StructuredQueue, { lock: 'disconnected' }))
      })
      await act(async () => {
        await queue?.send('A')
        await queue?.send('B')
      })
      await act(async () => renderer?.update(createElement(StructuredQueue, { lock: null })))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DEADLINE_MS + 1000)
      })
      expect(sent).toEqual(['A'])
      const later = readMobileNativeChatOfflineSends(SCOPE).find(({ text }) => text === 'B')!
      await act(async () => expect(await queue?.sendNow(later.id)).toBe(false))

      await act(async () => firstCheck.resolve(false))
      expect(
        readMobileNativeChatOfflineSends(SCOPE).map(({ text, paused }) => [text, paused])
      ).toEqual([
        ['A', 'failed'],
        ['B', undefined]
      ])
      check = secondCheck.promise
      await act(async () => {
        await queue?.resume()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DEADLINE_MS)
      })
      expect(sent).toEqual(['A', 'A'])

      await act(async () => secondCheck.resolve(true))
      expect(sent).toEqual(['A', 'A', 'B'])
      expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a lost reply to the reopened chat while its host lookup is out', async () => {
    const closedChatLookup = Promise.withResolvers<boolean>()
    const lookups: string[] = []
    const sent: string[] = []
    const StructuredQueue = structuredQueue(sent, (id) => {
      lookups.push(id)
      return lookups.length === 1 ? closedChatLookup.promise : Promise.resolve(false)
    })
    vi.useFakeTimers()
    try {
      await act(async () => {
        renderer = create(createElement(StructuredQueue, { lock: 'disconnected' }))
      })
      await act(async () => {
        await queue?.send('A')
        await queue?.send('B')
      })
      await act(async () => renderer?.update(createElement(StructuredQueue, { lock: null })))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DEADLINE_MS + 1000)
      })
      await act(async () => renderer?.unmount())
      await act(async () => {
        renderer = create(createElement(StructuredQueue, { lock: null }))
      })
      await act(async () => closedChatLookup.resolve(false))
      expect(sent).toEqual(['A'])

      const submissions: AgentJournalSubmission[] = [
        {
          clientMessageId: lookups[0],
          fence: 1,
          payloadFingerprint: 'A',
          dispatchState: 'accepted',
          providerItemId: null,
          reason: null,
          submittedAt: 0,
          resolvedAt: 0
        }
      ]
      await act(async () =>
        renderer?.update(createElement(StructuredQueue, { lock: null, submissions }))
      )
      expect(sent).toEqual(['A', 'B'])
      expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends a resumed message once a later message sent by hand is confirmed', async () => {
    const sent: string[] = []
    const StructuredQueue = structuredQueue(sent, () => Promise.resolve(true))
    restoreMobileNativeChatOfflineSends(SCOPE, [
      { text: 'first', images: [], files: [], skills: [], skillOrigin: null }
    ])
    vi.useFakeTimers()
    try {
      await act(async () => {
        renderer = create(createElement(StructuredQueue, { lock: null }))
      })
      await act(async () => {
        await queue?.send('later')
      })
      const later = readMobileNativeChatOfflineSends(SCOPE).find(({ text }) => text === 'later')!
      await act(async () => {
        await queue?.sendNow(later.id)
      })
      await act(async () => {
        await queue?.resume()
      })
      expect(sent).toEqual(['later'])

      await act(async () => {
        await vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DEADLINE_MS + 1000)
      })
      expect(sent).toEqual(['later', 'first'])

      await act(async () => {
        await vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DEADLINE_MS + 1000)
      })
      expect(sent).toEqual(['later', 'first'])
      expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an edited offline message on its saved agent even if the queue resumes during the edit', async () => {
    const target = { agent: 'codex', options: { model: 'gpt-6.3-astra' } }
    const received: { text: string; target?: MobileNativeChatSendIntent['targetSelection'] }[] = []
    const send: Send = async (text, intent) => {
      received.push({ text, target: intent?.targetSelection })
      return true
    }
    const message = { skills: [], skillOrigin: null, images: [], files: [] }
    restoreMobileNativeChatOfflineSends(SCOPE, [
      { ...message, text: 'original prompt', targetSelection: target },
      { ...message, text: 'follow-up' }
    ])
    await mount('disconnected', send)

    const [row] = readMobileNativeChatOfflineSends(SCOPE)
    await act(async () => {
      expect(await queue?.edit(row.id)).toBe(true)
      await queue?.resume()
    })
    await reconnect(send)
    expect(received).toEqual([])
    expect(await queue?.sendNow(row.id)).toBe(false)

    await act(async () => {
      const editor = queue?.editor
      editor?.change('edited prompt')
      expect(await editor?.save()).toBe(true)
    })

    expect(received).toEqual([
      { text: 'edited prompt', target },
      { text: 'follow-up', target: undefined }
    ])
  })

  it('pauses an emptied offline screenshot edit when switching chats instead of sending it on reconnect', async () => {
    const screenshot = {
      id: 'shot-1',
      path: '/tmp/shot.png',
      previewUri: 'file:///tmp/shot.png'
    }
    const received: { text: string; images: number }[] = []
    const send = vi.fn<Send>(async (text, intent) => {
      received.push({ text, images: intent?.queued?.images.length ?? 0 })
      return true
    })
    await mount('disconnected', send)
    await act(async () => {
      updateMobileNativeChatDraftInputs(SCOPE, (current) => ({ ...current, images: [screenshot] }))
      await queue?.send('[Image #1]')
      await queue?.send('later')
    })

    const [row] = readMobileNativeChatOfflineSends(SCOPE)
    // Explicit Cancel keeps the unpaused card unpaused.
    await act(async () => {
      expect(await queue?.edit(row.id)).toBe(true)
    })
    await act(async () => {
      queue?.editor?.removeImage(screenshot.id)
      queue?.editor?.cancel()
    })
    expect(readMobileNativeChatOfflineSends(SCOPE)[0]?.paused).toBeUndefined()

    await act(async () => {
      expect(await queue?.edit(row.id)).toBe(true)
    })
    await act(async () => {
      queue?.editor?.removeImage(screenshot.id)
    })
    expect(queue?.editor?.text).toBe('')
    // Save would delete it; leaving must not.
    expect(queue?.editor?.canSave).toBe(true)

    // Switch to another chat, then reconnect and return to this chat.
    await act(async () =>
      renderer?.update(createElement(Harness, { scope: OTHER_SCOPE, lock: 'disconnected', send }))
    )
    await reconnect(send, OTHER_SCOPE)
    await reconnect(send, SCOPE)

    expect(send).not.toHaveBeenCalled()
    expect(
      readMobileNativeChatOfflineSends(SCOPE).map(({ text, images, paused, editKey }) => ({
        text,
        images: images.length,
        paused,
        editKey
      }))
    ).toEqual([
      { text: '[Image #1]', images: 1, paused: 'edit', editKey: undefined },
      { text: 'later', images: 0, paused: undefined, editKey: undefined }
    ])

    // Reopening edit and leaving again without saving keeps the restored screenshot paused.
    await act(async () => {
      expect(await queue?.edit(row.id)).toBe(true)
    })
    await act(async () =>
      renderer?.update(createElement(Harness, { scope: OTHER_SCOPE, lock: null, send }))
    )
    await reconnect(send, SCOPE)
    expect(send).not.toHaveBeenCalled()
    expect(readMobileNativeChatOfflineSends(SCOPE)[0]?.paused).toBe('edit')

    // Saving a replacement edit clears the edit pause and lets the queue drain without Resume.
    await act(async () => {
      expect(await queue?.edit(row.id)).toBe(true)
    })
    await act(async () => {
      queue?.editor?.removeImage(screenshot.id)
      queue?.editor?.change('text only')
      expect(await queue?.editor?.save()).toBe(true)
    })
    expect(received).toEqual([
      { text: 'text only', images: 0 },
      { text: 'later', images: 0 }
    ])
  })

  it('pauses an emptied offline screenshot edit when its chat moves to another tab', async () => {
    const screenshot = {
      id: 'shot-2',
      path: '/tmp/shot-2.png',
      previewUri: 'file:///tmp/shot-2.png'
    }
    const send = vi.fn<Send>().mockResolvedValue(true)
    await mount('disconnected', send)
    await act(async () => {
      updateMobileNativeChatDraftInputs(SCOPE, (current) => ({ ...current, images: [screenshot] }))
      await queue?.send('[Image #1]')
    })

    const [first] = readMobileNativeChatOfflineSends(SCOPE)
    await act(async () => {
      expect(await queue?.edit(first.id)).toBe(true)
    })
    await act(async () => {
      queue?.editor?.removeImage(screenshot.id)
    })
    await act(async () => {
      moveMobileNativeChatTabDraft(SCOPE, MOVED_SCOPE)
    })

    await reconnect(send, MOVED_SCOPE)
    expect(send).not.toHaveBeenCalled()
    expect(
      readMobileNativeChatOfflineSends(MOVED_SCOPE).map(({ text, images, paused, editKey }) => ({
        text,
        images: images.length,
        paused,
        editKey
      }))
    ).toEqual([{ text: '[Image #1]', images: 1, paused: 'edit', editKey: undefined }])

    // A card already paused as 'closed' keeps that reason after an emptied leave.
    restoreMobileNativeChatOfflineSends(OTHER_SCOPE, [
      {
        text: '[Image #1]',
        skills: [],
        skillOrigin: null,
        images: [{ path: '/tmp/shot-2.png' }],
        files: []
      }
    ])
    await act(async () =>
      renderer?.update(createElement(Harness, { scope: OTHER_SCOPE, lock: 'disconnected', send }))
    )
    const [restored] = readMobileNativeChatOfflineSends(OTHER_SCOPE)
    await act(async () => {
      expect(await queue?.edit(restored.id)).toBe(true)
    })
    await act(async () => {
      queue?.editor?.removeImage(restored.images[0].id)
    })
    await act(async () =>
      renderer?.update(createElement(Harness, { scope: SCOPE, lock: 'disconnected', send }))
    )
    expect(readMobileNativeChatOfflineSends(OTHER_SCOPE)[0]?.paused).toBe('closed')
  })
})
