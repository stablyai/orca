// @vitest-environment happy-dom
import { createRef } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botMentionToken } from '#shared/bots/turns/bot-mention-context'
import {
  NativeChatBotMentionTargetContext,
  type NativeChatBotMentionTarget
} from '../../native-chat-room-context'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderDraft(
  value: string,
  lookup: (
    id: string,
    server?: string,
    client?: string
  ) => NativeChatBotMentionTarget | null | undefined
) {
  const inputRef = createRef<NativeChatComposerInput>()
  return render(
    <NativeChatBotMentionTargetContext.Provider value={lookup}>
      <NativeChatPromptEditor
        inputRef={inputRef}
        initialValue={value}
        disabled={false}
        placeholder="Ask anything, @ or /"
        onChange={() => {}}
        onSelect={() => {}}
      />
    </NativeChatBotMentionTargetContext.Provider>
  )
}

describe('NativeChatBotMentionPill host collision display', () => {
  it('shows host with Server icon only on colliding remote chips and keeps local/unique chips name-only', async () => {
    const targets = new Map<string, NativeChatBotMentionTarget>([
      ['eng-local', { name: 'Eng Bot', avatar: <span>E</span>, paused: false }],
      [
        'eng-work@work-mac',
        { name: 'Eng Bot', avatar: <span>E</span>, paused: false, hostLabel: 'Work Mac' }
      ],
      [
        'eng-build@build-box',
        { name: 'Eng Bot', avatar: <span>E</span>, paused: true, hostLabel: 'Build Box' }
      ],
      ['mob-work@work-mac', { name: 'Mobile bot', avatar: <span>M</span>, paused: false }]
    ])
    const draft = [
      botMentionToken({ id: 'eng-local', name: 'Eng Bot' }),
      botMentionToken({ id: 'eng-work', name: 'Eng Bot' }, undefined, 'work-mac'),
      botMentionToken({ id: 'eng-build', name: 'Eng Bot' }, undefined, 'build-box'),
      botMentionToken({ id: 'mob-work', name: 'Mobile bot' }, undefined, 'work-mac')
    ].join(' ')

    const { container } = renderDraft(draft, (id, server) =>
      targets.get(server ? `${id}@${server}` : id)
    )

    await waitFor(() =>
      expect(container.querySelectorAll('[data-native-chat-bot-mention]')).toHaveLength(4)
    )

    const pillOf = (id: string) =>
      container.querySelector<HTMLElement>(
        `[data-native-chat-bot-mention="${id}"] [data-slot="badge"]`
      )!

    // Local chip in a colliding pair stays name-only.
    const localPill = pillOf('eng-local')
    expect(localPill.querySelector('[data-slot="prompt-pill-host"]')).toBeNull()
    expect(localPill.getAttribute('title')).toBe('Eng Bot')
    expect(localPill.querySelector('.sr-only')?.textContent).toBe('Mentioned bot: Eng Bot')

    // Non-colliding remote chip stays name-only.
    const uniqueRemotePill = pillOf('mob-work')
    expect(uniqueRemotePill.querySelector('[data-slot="prompt-pill-host"]')).toBeNull()
    expect(uniqueRemotePill.getAttribute('title')).toBe('Mobile bot')
    expect(uniqueRemotePill.querySelector('.sr-only')?.textContent).toBe(
      'Mentioned bot: Mobile bot'
    )

    // Colliding remote chip shows 12px Server icon + host label and announces "Eng Bot on Work Mac".
    const collidingRemotePill = pillOf('eng-work')
    const hostEl = collidingRemotePill.querySelector('[data-slot="prompt-pill-host"]')
    expect(hostEl).not.toBeNull()
    expect(hostEl?.querySelector('svg')).not.toBeNull()
    expect(hostEl?.textContent).toBe('Work Mac')
    expect(collidingRemotePill.getAttribute('title')).toBe('Eng Bot on Work Mac')
    expect(collidingRemotePill.querySelector('.sr-only')?.textContent).toBe(
      'Mentioned bot: Eng Bot on Work Mac'
    )

    // Paused colliding remote chip preserves paused title and spoken suffix.
    const pausedPill = pillOf('eng-build')
    expect(pausedPill.querySelector('[data-slot="prompt-pill-host"]')?.textContent).toBe(
      'Build Box'
    )
    expect(pausedPill.getAttribute('title')).toBe('Eng Bot on Build Box: Paused')
    expect(pausedPill.querySelector('.sr-only')?.textContent).toBe(
      'Mentioned bot: Eng Bot on Build Box, paused'
    )
  })

  it('preserves distinguishing host suffixes via middle ellipsis when narrow', async () => {
    const callbacks: { cb: ResizeObserverCallback; target: Element; observer: ResizeObserver }[] =
      []
    class FakeResizeObserver implements ResizeObserver {
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(target: Element) {
        callbacks.push({ cb: this.cb, target, observer: this })
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MiddleEllipsisLabel only accesses font, letterSpacing, and measureText on the 2D canvas context.
    const fakeContext = {
      font: '',
      letterSpacing: '0px',
      measureText: (text: string) => ({ width: text.length * 7 })
    } as unknown as CanvasRenderingContext2D
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeContext)

    const targets = new Map<string, NativeChatBotMentionTarget>([
      [
        'rel-1@west-01',
        {
          name: 'Release Engineering Bot',
          avatar: <span>R</span>,
          paused: false,
          hostLabel: 'prod-build-linux-west-01'
        }
      ],
      [
        'rel-2@west-02',
        {
          name: 'Release Engineering Bot',
          avatar: <span>R</span>,
          paused: false,
          hostLabel: 'prod-build-linux-west-02'
        }
      ]
    ])
    const draft = [
      botMentionToken({ id: 'rel-1', name: 'Release Engineering Bot' }, undefined, 'west-01'),
      botMentionToken({ id: 'rel-2', name: 'Release Engineering Bot' }, undefined, 'west-02')
    ].join(' ')

    const { container } = renderDraft(draft, (id, server) =>
      targets.get(server ? `${id}@${server}` : id)
    )

    await waitFor(() => expect(callbacks).toHaveLength(2))

    act(() => {
      for (const entry of callbacks) {
        const rect = new DOMRect(0, 0, 105, 16)
        const boxSize: readonly ResizeObserverSize[] = [{ blockSize: 16, inlineSize: 105 }]
        const resizeEntry: ResizeObserverEntry = {
          target: entry.target,
          contentRect: rect,
          borderBoxSize: boxSize,
          contentBoxSize: boxSize,
          devicePixelContentBoxSize: boxSize
        }
        entry.cb([resizeEntry], entry.observer)
      }
    })

    const west1 = container.querySelector(
      '[data-native-chat-bot-mention="rel-1"] [data-slot="prompt-pill-host"]'
    )?.textContent
    const west2 = container.querySelector(
      '[data-native-chat-bot-mention="rel-2"] [data-slot="prompt-pill-host"]'
    )?.textContent

    expect(west1).toBe('prod-bu…west-01')
    expect(west2).toBe('prod-bu…west-02')
    expect(west1).not.toBe(west2)
    vi.unstubAllGlobals()
  })
})

describe('NativeChatPromptEditor plain-text paste', () => {
  it('inserts plain text on normal paste and skips already-prevented paste events', async () => {
    const inputRef = createRef<NativeChatComposerInput>()
    const { container } = render(
      <NativeChatPromptEditor
        inputRef={inputRef}
        initialValue="hello "
        disabled={false}
        placeholder="Ask anything"
        onChange={() => {}}
        onSelect={() => {}}
      />
    )

    const editorEl = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-native-chat-prompt-editor="true"]')
      expect(el).not.toBeNull()
      expect(inputRef.current).not.toBeNull()
      return el!
    })

    act(() => {
      inputRef.current?.setSelectionRange(6, 6)
    })

    const paste = (text: string, alreadyPrevented = false) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
      if (alreadyPrevented) {
        event.preventDefault()
      }
      act(() => {
        editorEl.dispatchEvent(event)
      })
      return event
    }

    const normal = paste('world\r\nnext')
    expect(normal.defaultPrevented).toBe(true)
    expect(inputRef.current?.value).toBe('hello world\nnext')

    paste('duplicate', true)
    expect(inputRef.current?.value).toBe('hello world\nnext')
  })
})
