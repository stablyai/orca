import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalSubmission } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { closeMobileNativeChatTabDraft } from '../drafts/mobile-native-chat-draft-store'
import {
  mobileNativeChatDraftDestination,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { moveMobileNativeChatTabDraft } from '../drafts/mobile-native-chat-draft-move'
import { parseSavedDrafts } from '../drafts/mobile-native-chat-saved-drafts'
import { registerSavedMobileNativeChatInFlightSends } from './mobile-native-chat-in-flight-sends'
import {
  beginMobileNativeChatOfflineSend,
  queueMobileNativeChatOfflineSend,
  readMobileNativeChatOfflineSends,
  restoreMobileNativeChatOfflineSends,
  savedMobileNativeChatOfflineSends,
  settleMobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import {
  useMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineQueue
} from './use-mobile-native-chat-offline-sends'

import { loadMobileNativeChatDrafts } from '../drafts/mobile-native-chat-draft-persistence'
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

describe('useMobileNativeChatOfflineQueue', () => {
  let renderer: ReactTestRenderer | null = null
  let queue: MobileNativeChatOfflineQueue | null = null
  let releasePending: (() => void) | null = null
  let pendingSend: Promise<boolean> | null = null

  function Harness({
    scope = SCOPE,
    lock,
    send,
    sessionId,
    readTargetSelection
  }: {
    scope?: string
    lock: MobileNativeChatInputLockReason | null
    send: Send
    sessionId?: string
    readTargetSelection?: () => { agent: string; options?: Record<string, string> } | undefined
  }) {
    queue = useMobileNativeChatOfflineQueue({
      scope,
      sessionId,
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
        sessionId: 'session',
        composerScopeKey: SCOPE,
        submissions,
        queuedMessages: null,
        onSendError: () => {},
        confirmRecorded: async (id) => ({ recorded: await confirmRecorded(id) })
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
        clearDraftForSend: () => true,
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
        sessionId: 'session',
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

  it('keeps a pending send single across remounts and drains later messages when it settles', async () => {
    const delivered: string[] = []
    let finishFirst: ((sent: boolean) => void) | undefined
    const send: Send = (text) => {
      delivered.push(text)
      pendingSend =
        text === 'first'
          ? new Promise<boolean>((resolve) => {
              finishFirst = resolve
              releasePending = () => resolve(false)
            })
          : Promise.resolve(true)
      return pendingSend
    }
    await mount('disconnected', send)
    await act(async () => {
      await queue?.send('first')
      await queue?.send('second')
    })
    await reconnect(send)
    await act(async () => renderer?.unmount())
    await mount(null, send)

    expect(delivered).toEqual(['first'])
    const [pending, later] = readMobileNativeChatOfflineSends(SCOPE)
    expect(pending.text).toBe('first')
    let resent: (boolean | undefined)[] = []
    await act(async () => {
      resent = [await queue?.sendNow(pending.id), await queue?.sendNow(later.id)]
    })
    expect(resent).toEqual([false, false])

    await act(async () => finishFirst?.(true))

    expect(delivered).toEqual(['first', 'second'])
    expect(queue?.sends).toEqual([])
  })

  it.each([false, true])(
    'dispatches the next session once when the previous reply settles (scoped: %s)',
    async (scoped) => {
      const delivered: string[] = []
      const send: Send = async (text) => {
        delivered.push(text)
        return true
      }
      const payload = { skills: [], images: [], files: [], skillOrigin: null }
      await act(async () => {
        renderer = create(createElement(Harness, { lock: null, send, sessionId: 'A' }))
        queueMobileNativeChatOfflineSend(SCOPE, { ...payload, text: 'Reply A', sessionId: 'A' })
        const [head] = readMobileNativeChatOfflineSends(SCOPE)
        expect(beginMobileNativeChatOfflineSend(SCOPE, head.id, false)).toBeDefined()
      })
      const [first] = readMobileNativeChatOfflineSends(SCOPE)
      await act(async () => {
        renderer?.update(createElement(Harness, { lock: null, send, sessionId: 'B' }))
        queueMobileNativeChatOfflineSend(SCOPE, {
          ...payload,
          text: 'Message B',
          ...(scoped ? { sessionId: 'B' } : {})
        })
      })
      expect(delivered).toEqual(scoped ? ['Message B'] : [])
      await act(async () => settleMobileNativeChatOfflineSend(SCOPE, first.id, true))
      expect(delivered).toEqual(['Message B'])
      expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
    }
  )

  it('keeps a queued message paused when its send hands it back before returning', async () => {
    const send = vi.fn<Send>(async (_text, intent) => {
      intent?.onHandBack?.()
      return true
    })
    await mount('disconnected', send)
    await act(async () => {
      await queue?.send('/compact')
    })
    await reconnect(send)

    expect(
      readMobileNativeChatOfflineSends(SCOPE).map(({ text, paused }) => [text, paused])
    ).toEqual([['/compact', 'failed']])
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

  const refusal: AgentJournalSubmission = {
    clientMessageId: 'retry',
    fence: 1,
    payloadFingerprint: 'A',
    dispatchState: 'rejected',
    providerItemId: null,
    reason: 'provider_write_failed',
    submittedAt: 1,
    resolvedAt: 2
  }
  const handoff = { ...refusal, clientMessageId: 'H', queuedMessageId: 'Q' }

  it.each(['loaded', 'late'])(
    'keeps a deleted card out of Resume when its failed handoff is %s',
    async (timing) => {
      const sent: string[] = []
      const StructuredQueue = structuredQueue(sent, async () => true)
      const text = '> Original\n\nReply'
      const reopen = async (draft: unknown, submissions: AgentJournalSubmission[]) => {
        const saved = parseSavedDrafts({ chatDrafts: { tab: draft } }).get('tab')!
        registerSavedMobileNativeChatInFlightSends(SCOPE, saved.inFlight)
        restoreMobileNativeChatOfflineSends(SCOPE, saved.queued!, saved.inFlight)
        await act(async () => {
          renderer = create(createElement(StructuredQueue, { lock: null, submissions }))
        })
      }
      vi.useFakeTimers()
      try {
        await reopen(
          {
            text: '',
            inFlight: [
              {
                id: 'local',
                kind: 'structured',
                sessionId: 'session',
                clientMessageId: 'Q',
                text,
                normalizedText: text,
                reply: true,
                replySourceMessageId: 'original',
                previouslyUnconfirmed: false,
                queueSequence: 1,
                files: [
                  { path: 'context.txt', name: 'context.txt', mime: 'text/plain', byteLength: 1 }
                ]
              }
            ],
            queued: [{ text: 'B', seq: 2 }]
          },
          timing === 'loaded' ? [handoff] : []
        )
        await act(async () => {
          await vi.advanceTimersByTimeAsync(UNCONFIRMED_SEND_DEADLINE_MS + 1000)
        })
        if (timing === 'late') {
          await act(async () =>
            renderer?.update(createElement(StructuredQueue, { lock: null, submissions: [handoff] }))
          )
        }
        await act(async () => {
          await queue?.resume()
        })
        expect(sent).toEqual([])
        const queued = savedMobileNativeChatOfflineSends(SCOPE, [])
        await act(async () => renderer?.unmount())
        closeMobileNativeChatTabDraft(SCOPE)
        await reopen({ text: '', queued }, [handoff])
        await act(async () => {
          await queue?.resume()
        })
        expect(sent).toEqual([])
        const [first, second] = readMobileNativeChatOfflineSends(SCOPE)
        expect(first).toMatchObject({
          text,
          clientMessageId: 'Q',
          replySourceMessageId: 'original',
          files: [{ path: 'context.txt' }],
          paused: 'unconfirmed'
        })
        expect(first.sending).toBeUndefined()
        expect(second.text).toBe('B')
        await act(async () => {
          await queue?.remove([first.id])
        })
        expect(sent).toEqual(['B'])
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('keeps a prior card ambiguous until its successful handoff arrives out of order', async () => {
    const sent: string[] = []
    const StructuredQueue = structuredQueue(sent, async () => true)
    const queued = {
      text: 'A',
      sessionId: 'session',
      clientMessageId: 'retry',
      priorClientMessageIds: ['Q'],
      unconfirmed: true as const,
      skills: [],
      skillOrigin: null,
      files: [],
      images: []
    }
    restoreMobileNativeChatOfflineSends(SCOPE, [queued])
    const submissions = [
      {
        ...refusal,
        clientMessageId: 'Q',
        keptAsQueuedMessageId: 'Q',
        reason: 'host_restarted_before_delivery'
      },
      handoff,
      refusal
    ]
    await act(async () => {
      renderer = create(createElement(StructuredQueue, { lock: null, submissions }))
    })
    expect(readMobileNativeChatOfflineSends(SCOPE)).toMatchObject([{ paused: 'unconfirmed' }])
    const accepted: AgentJournalSubmission = {
      ...refusal,
      clientMessageId: 'H2',
      queuedMessageId: 'Q',
      dispatchState: 'accepted',
      reason: null
    }
    await act(async () =>
      renderer?.update(
        createElement(StructuredQueue, { lock: null, submissions: [accepted, ...submissions] })
      )
    )
    await act(async () => {
      await queue?.resume()
    })
    expect(sent).toEqual([])
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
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
    restoreMobileNativeChatOfflineSends(
      SCOPE,
      [
        { ...message, text: 'original prompt', targetSelection: target },
        { ...message, text: 'follow-up' }
      ],
      []
    )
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
