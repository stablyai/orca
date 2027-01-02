// @vitest-environment happy-dom
import { cleanup, render, renderHook } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { useNativeChatVisualMarkdownExtension } from './native-chat-visual-markdown-extension'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '../../../../lib/agent-session/tab-identity/native-chat-visual-owner'

const owner: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'session',
  worktreeId: 'workspace'
}

function Chat({ children }: { children: ReactNode }) {
  return (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      {children}
    </NativeChatVisualOwnerContext.Provider>
  )
}

let mounts = 0
let unmounts = 0

function Card({ id }: { id: string }) {
  useEffect(() => {
    mounts++
    return () => {
      unmounts++
    }
  }, [])
  return <div data-card={id} />
}

vi.mock('./NativeChatInlineVisual', () => ({
  NativeChatInlineVisual: ({ file }: { file: string }) => <Card id={file} />
}))
vi.mock('../../NativeChatWebhookCard', () => ({
  NativeChatWebhookCard: ({ hookId }: { hookId: string }) => <Card id={hookId} />
}))

afterEach(() => {
  cleanup()
  mounts = 0
  unmounts = 0
})

const hookId = 'wh_0123456789abcdef'
const webhook = `::orca-webhook{hook="${hookId}"}`
const visuals = Array.from({ length: 10 }, (_, i) => `::orca-visual{file="v${i + 1}.html"}`)

it.each(['visuals', 'mixed'])(
  'keeps eight cards mounted while streaming %s across blocks',
  (kind) => {
    const lines = [...visuals]
    if (kind === 'mixed') {
      lines[2] = webhook
      lines[8] = '::orca-webhook{hook="wh_fedcba9876543210"}'
    }
    const reply = (count: number, growing = true) => (
      <NativeChatMarkdown
        visualMessageId="reply"
        variant="document"
        growing={growing}
        content={lines.slice(0, count).join('\n\n')}
      />
    )
    const view = render(reply(8), { wrapper: Chat })
    expect(view.container.querySelectorAll('[data-card]')).toHaveLength(8)
    for (const [count, growing] of [
      [9, true],
      [10, true],
      [10, false]
    ] as const) {
      view.rerender(reply(count, growing))
      expect(view.container.querySelectorAll('[data-card]')).toHaveLength(8)
      expect(Array.from(view.container.querySelectorAll('p'), (p) => p.textContent)).toEqual(
        lines.slice(8, count)
      )
      expect(mounts).toBe(8)
      expect(unmounts).toBe(0)
    }
  }
)

it.each([
  ['::orca-visual{file="first.html"}', 'first.html'],
  [webhook, hookId]
])('keeps an ordered list after %s intact across streaming and reload', (first, id) => {
  const nested = '::orca-visual{file="nested.html"}'
  const prefix = `${first}\n2. Compare\n\n   ${nested}`
  const content = [prefix, ...visuals.slice(0, 8)].join('\n\n')
  const reply = (text: string, growing: boolean) => (
    <NativeChatMarkdown
      visualMessageId="reply"
      variant="document"
      content={text}
      growing={growing}
    />
  )
  function checkCards(container: HTMLElement) {
    expect(
      Array.from(container.querySelectorAll('[data-card]'), (card) =>
        card.getAttribute('data-card')
      )
    ).toEqual([id, 'v1.html', 'v2.html', 'v3.html', 'v4.html', 'v5.html', 'v6.html', 'v7.html'])
    expect(container.querySelector('ol li')?.textContent).toContain(nested)
    expect(container.querySelector('[data-card] + p')?.textContent).toBe(visuals[7])
  }

  const view = render(reply(prefix, true), { wrapper: Chat })
  view.rerender(reply(content, true))
  checkCards(view.container)
  view.rerender(reply(content, false))
  checkCards(view.container)
  checkCards(render(reply(content, false), { wrapper: Chat }).container)
})

it('keeps the eighth adjacent directive mounted when a stream starts with a BOM', () => {
  const view = render(<NativeChatMarkdown visualMessageId="reply" content="" growing />, {
    wrapper: Chat
  })
  let content = '\uFEFF'
  for (const line of visuals) {
    content += `${line}\n`
    view.rerender(<NativeChatMarkdown visualMessageId="reply" content={content} growing />)
  }
  expect(view.container.querySelectorAll('[data-card]')).toHaveLength(8)
  expect(view.container.querySelector('[data-card="v8.html"]')).not.toBeNull()
})

it('keeps an interior BOM literal at a directive boundary', () => {
  const content = [visuals[0], `\uFEFF${visuals[9]}`, ...visuals.slice(1, 8)].join('\n')
  const view = render(<NativeChatMarkdown visualMessageId="reply" content={content} growing />, {
    wrapper: Chat
  })
  expect(view.container.querySelectorAll('[data-card]')).toHaveLength(8)
  expect(view.container.textContent).toContain(visuals[9])
})

it('ignores nested directives and spends the last slot on the first of two adjacent directives', () => {
  const { result } = renderHook(() => useNativeChatVisualMarkdownExtension('reply'), {
    wrapper: Chat
  })
  const prefix = [`> ${webhook}`, `~~~\n${visuals[9]}\n~~~`, ...visuals.slice(0, 7)].join('\n\n')
  const view = render(
    <CommentMarkdown variant="document" extension={result.current} content={prefix} growing />
  )
  const content = `${prefix}\n\n${webhook}\n${visuals[8]}`
  view.rerender(
    <CommentMarkdown variant="document" extension={result.current} content={content} growing />
  )
  expect(view.container.querySelectorAll('[data-card]')).toHaveLength(8)
  expect(view.container.querySelectorAll('[data-card]')[7].getAttribute('data-card')).toBe(hookId)
  expect(view.container.querySelector('[data-card] + p')?.textContent).toBe(visuals[8])
})

it.each([
  [visuals[0], 'v1.html', '::orca-visual{'],
  [webhook, hookId, '::orca-webhook{']
])('recognizes %s directly after streamed prose', (line, id, marker) => {
  const { result } = renderHook(() => useNativeChatVisualMarkdownExtension('reply'), {
    wrapper: Chat
  })
  const reply = (content: string, growing = true) => (
    <CommentMarkdown
      variant="document"
      extension={result.current}
      content={content}
      growing={growing}
    />
  )
  const view = render(reply('Summary'))
  const content = `Summary\n${line}`
  for (const growing of [true, false]) {
    view.rerender(reply(content, growing))
    expect(view.container.querySelector('p')?.textContent).toBe('Summary')
    expect(view.container.querySelector('[data-card]')?.getAttribute('data-card')).toBe(id)
  }
  expect(result.current?.extraFlowSyntaxMarkers).toContain(marker)
})
