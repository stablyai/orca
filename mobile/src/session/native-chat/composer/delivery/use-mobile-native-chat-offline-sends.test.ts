import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { closeMobileNativeChatTabDraft } from '../drafts/mobile-native-chat-draft-store'
import { updateMobileNativeChatDraftInputs } from '../drafts/mobile-native-chat-draft-inputs'
import { moveMobileNativeChatTabDraft } from '../drafts/mobile-native-chat-draft-move'
import {
  beginMobileNativeChatOfflineSend,
  queueMobileNativeChatOfflineSend,
  readMobileNativeChatOfflineSends,
  restoreMobileNativeChatOfflineSends,
  settleMobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import {
  useMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineQueue
} from './use-mobile-native-chat-offline-sends'

import { loadMobileNativeChatDrafts } from '../drafts/mobile-native-chat-draft-persistence'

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

  it('brings an unconfirmed queued message back paused instead of sending it again', async () => {
    let handBack: (() => void) | undefined
    const send = vi.fn<Send>(async (_text, intent) => {
      handBack = intent?.onHandBack
      return true
    })
    await mount('disconnected', send)
    await act(async () => {
      await queue?.send('maybe landed')
    })
    await reconnect(send)
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])

    await act(async () => handBack?.())

    expect(
      readMobileNativeChatOfflineSends(SCOPE).map(({ text, paused }) => [text, paused])
    ).toEqual([['maybe landed', 'failed']])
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
    expect(queue?.editor?.canSave).toBe(false)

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
