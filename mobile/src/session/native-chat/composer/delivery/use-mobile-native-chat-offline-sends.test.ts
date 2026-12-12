import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatInputLockReason } from '../../MobileNativeChatView'
import { closeMobileNativeChatTabDraft } from '../drafts/mobile-native-chat-draft-store'
import {
  readMobileNativeChatOfflineSends,
  updateMobileNativeChatOfflineSendImages
} from './mobile-native-chat-offline-sends'
import {
  useMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineQueue,
  type PrepareOfflineQueuedImages
} from './use-mobile-native-chat-offline-sends'
import { updateMobileNativeChatDraftInputs } from '../drafts/mobile-native-chat-draft-inputs'

import { loadMobileNativeChatDrafts } from '../drafts/mobile-native-chat-draft-persistence'
import { sharedAgentChatInputLock } from '../../../../bots/shared-agents/shared-agent-chat-held'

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

  let prepare: PrepareOfflineQueuedImages | undefined

  function Harness({
    lock,
    send,
    scope = SCOPE,
    held = false
  }: {
    lock: MobileNativeChatInputLockReason | null
    send: Send
    scope?: string
    held?: boolean
  }) {
    queue = useMobileNativeChatOfflineQueue({
      scope,
      inputLockReason: lock,
      held,
      send,
      prepareQueuedImages: prepare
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

  // Queues `text` offline carrying two images kept only on the phone.
  async function queueWithCachedImages(text: string): Promise<void> {
    updateMobileNativeChatDraftInputs(SCOPE, (inputs) => ({
      ...inputs,
      images: [
        { id: 'a', path: '', previewUri: '', cacheId: 'cache-a', uploadState: 'waiting' },
        { id: 'b', path: '', previewUri: '', cacheId: 'cache-b', uploadState: 'waiting' }
      ]
    }))
    await act(async () => {
      await queue?.send(text)
    })
  }

  // Resolves each image in order; `stopAt` returns that outcome on the image with this id.
  function prepareUploading(stopAt?: { id: string; outcome: 'failed' | 'missing-image' }) {
    const seen: { sending: boolean | undefined }[] = []
    const fn = vi.fn<PrepareOfflineQueuedImages>(async (scope, queued) => {
      for (const image of queued.images) {
        if (image.path) {
          continue
        }
        seen.push({ sending: readMobileNativeChatOfflineSends(scope)[0]?.sending })
        if (stopAt?.id === image.id) {
          if (stopAt.outcome === 'missing-image') {
            const live = readMobileNativeChatOfflineSends(scope).find((s) => s.id === queued.id)!
            updateMobileNativeChatOfflineSendImages(
              scope,
              queued.id,
              live.images.map((i) => (i.id === image.id ? { ...i, uploadState: 'missing' } : i))
            )
          }
          return stopAt.outcome
        }
        const live = readMobileNativeChatOfflineSends(scope).find((s) => s.id === queued.id)!
        updateMobileNativeChatOfflineSendImages(
          scope,
          queued.id,
          live.images.map((i) =>
            i.id === image.id ? { ...i, path: `/host/${image.id}.png`, uploadState: 'uploaded' } : i
          )
        )
      }
      return 'ready'
    })
    return { fn, seen }
  }

  afterEach(async () => {
    prepare = undefined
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

  it('uploads queued images after the send begins, keeps resolved paths on failure and retries only the rest (iv)', async () => {
    const send = vi.fn<Send>().mockResolvedValue(true)
    const first = prepareUploading({ id: 'b', outcome: 'failed' })
    prepare = first.fn
    await mount('disconnected', send)
    await queueWithCachedImages('with photos')
    await reconnect(send)

    expect(send).not.toHaveBeenCalled()
    // Prepared while the entry is marked on its way, and resolving an image keeps that mark.
    expect(first.seen).toEqual([{ sending: true }, { sending: true }])
    const [paused] = readMobileNativeChatOfflineSends(SCOPE)
    expect(paused?.paused).toBe('failed')
    expect(paused?.images.map((image) => image.path)).toEqual(['/host/a.png', ''])

    const second = prepareUploading()
    prepare = second.fn
    await reconnect(send)
    await act(async () => {
      await queue?.resume()
    })
    expect(second.seen).toHaveLength(1)
    expect(send.mock.calls[0]?.[1]?.queued?.images.map((image) => image.path)).toEqual([
      '/host/a.png',
      '/host/b.png'
    ])
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
  })

  it('pauses on an expired image without sending, skips it on Resume, and sends without it on request (iv, C2)', async () => {
    const send = vi.fn<Send>().mockResolvedValue(true)
    prepare = prepareUploading({ id: 'b', outcome: 'missing-image' }).fn
    await mount('disconnected', send)
    await queueWithCachedImages('caption')
    await reconnect(send)

    const [expired] = readMobileNativeChatOfflineSends(SCOPE)
    expect(expired?.paused).toBe('missing-image')
    await act(async () => {
      await queue?.resume()
    })
    expect(readMobileNativeChatOfflineSends(SCOPE)[0]?.paused).toBe('missing-image')
    let sentNow: boolean | undefined
    await act(async () => {
      sentNow = await queue?.sendNow(expired!.id)
    })
    expect(sentNow).toBe(false)
    expect(send).not.toHaveBeenCalled()

    await act(async () => {
      await queue?.sendWithoutMissingImages(expired!.id)
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toBe('caption')
    expect(send.mock.calls[0]?.[1]?.queued?.images.map((image) => image.path)).toEqual([
      '/host/a.png'
    ])
  })

  it('sends nothing for a queued message deleted while its images upload (C3)', async () => {
    const send = vi.fn<Send>().mockResolvedValue(true)
    let releaseUpload: (() => void) | undefined
    prepare = vi.fn<PrepareOfflineQueuedImages>(async () => {
      await new Promise<void>((resolve) => {
        releaseUpload = resolve
      })
      return 'ready'
    })
    await mount('disconnected', send)
    await queueWithCachedImages('deleted midway')
    await reconnect(send)
    const [entry] = readMobileNativeChatOfflineSends(SCOPE)
    await act(async () => {
      await queue?.remove([entry!.id])
      releaseUpload?.()
    })
    expect(send).not.toHaveBeenCalled()
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
  })

  it('hands back a queued message with the image paths it already uploaded (C3)', async () => {
    const send = vi.fn<Send>(async (_text, intent) => {
      intent?.onHandBack?.()
      return true
    })
    prepare = prepareUploading().fn
    await mount('disconnected', send)
    await queueWithCachedImages('handed back')
    await reconnect(send)

    const [back] = readMobileNativeChatOfflineSends(SCOPE)
    expect(back?.paused).toBe('failed')
    expect(back?.images.map((image) => image.path)).toEqual(['/host/a.png', '/host/b.png'])
  })

  // Uploads every image once `release` is called, saving each path as the real step does.
  function prepareAfterRelease() {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fn = vi.fn<PrepareOfflineQueuedImages>(async (scope, queued) => {
      await gate
      updateMobileNativeChatOfflineSendImages(
        scope,
        queued.id,
        queued.images.map((i) => ({ ...i, path: `/host/${i.id}.png`, uploadState: 'uploaded' }))
      )
      return 'ready'
    })
    return { fn, release: () => release() }
  }

  it.each([
    ['another tab shows', { scope: 'host\0worktree\0other' }],
    ['a prompt holds the chat', { held: true }]
  ])(
    'keeps a queued message queued, with its uploaded paths, when %s once its images are up',
    async (_case, change) => {
      const send = vi.fn<Send>().mockResolvedValue(true)
      const prep = prepareAfterRelease()
      prepare = prep.fn
      await mount('disconnected', send)
      await queueWithCachedImages('for this tab')
      await reconnect(send)
      expect(prep.fn).toHaveBeenCalledTimes(1)

      await act(async () =>
        renderer?.update(createElement(Harness, { lock: null, send, ...change }))
      )
      await act(async () => prep.release())

      expect(send).not.toHaveBeenCalled()
      const [kept] = readMobileNativeChatOfflineSends(SCOPE)
      expect(kept?.sending).toBeUndefined()
      expect(kept?.paused).toBeUndefined()
      expect(kept?.images.map((image) => image.path)).toEqual(['/host/a.png', '/host/b.png'])

      // Back on its chat, ready: it goes on its own, without uploading again.
      await reconnect(send)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]?.[0]).toBe('for this tab')
      expect(prep.fn).toHaveBeenCalledTimes(1)
      expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
    }
  )

  it('brings a late-unconfirmed message back no longer sending, with its uploaded paths, and sends it again on Resume', async () => {
    let handBack: (() => void) | undefined
    const send = vi.fn<Send>(async (_text, intent) => {
      handBack ??= intent?.onHandBack
      return true
    })
    prepare = prepareUploading().fn
    await mount('disconnected', send)
    await queueWithCachedImages('late answer')
    await reconnect(send)
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])

    // The reply is lost after the send settled: the message returns, paused, not on its way.
    await act(async () => handBack?.())
    const [back] = readMobileNativeChatOfflineSends(SCOPE)
    expect(back?.sending).toBeUndefined()
    expect(back?.paused).toBe('failed')
    expect(back?.images.map((image) => image.path)).toEqual(['/host/a.png', '/host/b.png'])

    await act(async () => {
      await queue?.resume()
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[1]?.queued?.images.map((image) => image.path)).toEqual([
      '/host/a.png',
      '/host/b.png'
    ])
    expect(readMobileNativeChatOfflineSends(SCOPE)).toEqual([])
  })
})
