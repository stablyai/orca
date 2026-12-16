// @vitest-environment happy-dom

import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'
import { focusNativeChatPromptCard } from './use-native-chat-prompt-card-focus'
import { useNativeChatComposerMount } from '../composer/focus/native-chat-composer-mount'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  container = document.createElement('div')
  container.setAttribute('data-native-chat-root', 'true')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const approval = {
  title: 'Run a command?',
  description: 'mkdir /tmp/x',
  options: [
    { label: 'Allow', send: 'accept' },
    { label: 'Deny', send: 'decline' }
  ]
}

function Composer({ draft }: { draft: string }): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  const input = useRef<NativeChatComposerInput>({
    value: draft,
    selectionStart: 0,
    selectionEnd: 0,
    disabled: false,
    focus: () => {},
    select: () => {},
    setSelectionRange: () => {},
    contains: (node) => node === ref.current
  })
  useNativeChatComposerMount('scope', input.current, () => false, false)
  return <textarea ref={ref} autoFocus />
}

function Card(props: { placement?: 'composer' | 'stacked' }): React.JSX.Element {
  return <NativeChatApprovalCard approval={approval} onChoose={() => {}} shouldFocus {...props} />
}

const render = (node: React.ReactNode): void => act(() => root.render(node))
const allow = (): HTMLButtonElement =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === 'Allow')!
const card = (): HTMLElement => container.querySelector<HTMLElement>('[role="group"]')!

it('focuses the default answer when the card replaces an empty composer', () => {
  render(<Composer draft="" />)
  render(<Card />)
  expect(document.activeElement).toBe(allow())
})

// A keystroke meant for the draft must not press Allow.
it('keeps focus on the card when it replaces a focused composer holding a draft', () => {
  render(<Composer draft="and then" />)
  expect(document.activeElement?.tagName).toBe('TEXTAREA')
  render(<Card />)
  expect(document.activeElement).toBe(card())
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  act(() => {
    card().dispatchEvent(tab)
  })
  expect(document.activeElement).toBe(allow())
})

it('describes the default answer with the request it approves', () => {
  render(<Card />)
  const id = allow().getAttribute('aria-describedby')
  expect(id && document.getElementById(id)?.textContent).toContain('mkdir /tmp/x')
})

it('never offers a stacked card to later focus handoffs', () => {
  render(<Card placement="stacked" />)
  expect(focusNativeChatPromptCard(container, null)).toBe(false)
})

// A browser activates a button unless the key event is default-prevented.
function press(type: 'keydown' | 'keyup', key: string, repeat = false): boolean {
  const event = new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true })
  act(() => {
    allow().dispatchEvent(event)
  })
  return !event.defaultPrevented
}

// Enter held to send the message focus moved from must not approve the next request.
it('ignores a held Enter on the focused default answer but takes a fresh press', () => {
  render(<Composer draft="" />)
  render(<Card />)
  expect(document.activeElement).toBe(allow())
  expect(press('keydown', 'Enter', true)).toBe(false)
  expect(press('keydown', 'Enter')).toBe(true)
})

it('activates on Space only after a fresh Space press on the button', () => {
  render(<Composer draft="" />)
  render(<Card />)
  expect(press('keydown', ' ', true)).toBe(false)
  expect(press('keyup', ' ')).toBe(false)
  expect(press('keydown', ' ')).toBe(true)
  expect(press('keyup', ' ')).toBe(true)
})

it('places the caret at the end when typing focuses an approval reply that already holds text', () => {
  render(
    <NativeChatApprovalCard
      approval={approval}
      onChoose={() => {}}
      shouldFocus
      declineWords={{
        optionId: 'decline',
        value: 'hold on',
        disabled: false,
        onChange: () => {},
        onSend: () => {},
        sendLabel: 'Send note',
        placeholder: 'Tell the agent why'
      }}
    />
  )
  const field = container.querySelector<HTMLTextAreaElement>('textarea')!
  const sendNote = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Send note'
  )!
  field.focus()
  field.setSelectionRange(0, 0)
  sendNote.focus()
  act(() => {
    sendNote.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
    )
  })
  expect(document.activeElement).toBe(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([7, 7])
})
