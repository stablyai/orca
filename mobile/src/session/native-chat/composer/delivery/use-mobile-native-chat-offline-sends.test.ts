import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { closeMobileNativeChatTabDraft } from '../drafts/mobile-native-chat-draft-store'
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
import { sharedAgentChatInputLock } from '../../../../bots/shared-agents/shared-agent-chat-held'
import {
  clearTerminalInputHistory,
  loadTerminalInputHistory
} from '../../../../terminal/history/terminal-input-history'
import {
  composeAnnotatedMessageText,
  createMobileNativeChatAnnotation
} from '../annotations/mobile-native-chat-annotations'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const SCOPE = 'host\0worktree\0tab'

type Send = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

describe('useMobileNativeChatOfflineQueue', () => {
  let renderer: ReactTestRenderer | null = null
  let queue: MobileNativeChatOfflineQueue | null = null
  let releasePending: (() => void) | null = null
  let pendingSend: Promise<boolean> | null = null

  function Harness({
    lock,
    send,
    readTargetSelection
  }: {
    lock: MobileNativeChatInputLockReason | null
    send: Send
    readTargetSelection?: () => { agent: string; options?: Record<string, string> } | undefined
  }) {
    queue = useMobileNativeChatOfflineQueue({
      scope: SCOPE,
      inputLockReason: lock,
      held: false,
      send,
      readTargetSelection
    })
    return null
  }

  async function mount(lock: MobileNativeChatInputLockReason | null, send: Send): Promise<void> {
    await act(async () => {
      renderer = create(createElement(Harness, { lock, send }))
    })
  }

  async function reconnect(send: Send): Promise<void> {
    await act(async () => renderer?.update(createElement(Harness, { lock: null, send })))
  }

  afterEach(async () => {
    act(() => renderer?.unmount())
    renderer = null
    queue = null
    await loadMobileNativeChatDrafts('host', 'worktree')
    closeMobileNativeChatTabDraft('host\0worktree\0tab')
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
      expect((await loadTerminalInputHistory()).map((entry) => entry.text)).toEqual([
        'ordinary message'
      ])
    }
  )

  it('queues nothing for a shared agent whose host is away and holds nothing, and shows no composer', async () => {
    const send = vi.fn<Send>().mockResolvedValue(false)
    await mount(sharedAgentChatInputLock(false, false), send)
    expect(queue?.composerHidden).toBe(true)
    expect(queue?.composerLock.offline).toBe(false)
    await act(async () => {
      await queue?.send('hello')
    })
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

  it('snapshots targetSelection when queueing offline and carries it through drain', async () => {
    const target = { agent: 'codex', options: { model: 'gpt-6.3-astra' } }
    const receivedIntents: (MobileNativeChatSendIntent | undefined)[] = []
    const send = vi.fn<Send>(async (_text, intent) => (receivedIntents.push(intent), true))
    await act(
      async () =>
        void (renderer = create(
          createElement(Harness, { lock: 'disconnected', send, readTargetSelection: () => target })
        ))
    )
    await act(async () => void (await queue?.send('run on codex')))
    expect(readMobileNativeChatOfflineSends(SCOPE)[0]?.targetSelection).toEqual(target)
    expect(savedMobileNativeChatOfflineSends(SCOPE, [])[0]?.targetSelection).toEqual(target)
    await reconnect(send)
    expect(receivedIntents[0]?.targetSelection).toEqual(target)
    expect(receivedIntents[0]?.queued?.targetSelection).toEqual(target)
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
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

  it('keeps an open edit when leaving the chat, so the original never sends', async () => {
    const received: string[] = []
    const send: Send = async (text) => (received.push(text), true)
    await mount('disconnected', send)
    await act(async () => void (await queue?.send('saved prompt')))
    const [row] = readMobileNativeChatOfflineSends(SCOPE)
    await act(async () => void (await queue?.edit(row.id)))
    await act(async () => queue?.editor?.change('edited prompt'))
    await act(async () => renderer?.unmount())
    await mount(null, send)

    expect(received).toEqual(['edited prompt'])
  })
})
