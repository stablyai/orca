// @vitest-environment happy-dom

import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'
import { useNativeChatComposerMount } from '@/store/native-chat/mounted-composers/native-chat-composer-mount'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { noteComposerKey } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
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
    selectionStart: draft.length,
    selectionEnd: draft.length,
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

// Enter typed for another field must not approve a request that arrives meanwhile.
it('leaves focus in a field still in use but takes it from a hidden composer', () => {
  const field = (hidden: boolean, card: boolean): React.JSX.Element => (
    <>
      <div hidden={hidden}>
        <textarea autoFocus />
      </div>
      {card ? <Card /> : null}
    </>
  )
  render(field(false, false))
  const textarea = container.querySelector('textarea')
  expect(document.activeElement).toBe(textarea)
  render(field(false, true))
  expect(document.activeElement).toBe(textarea)

  render(field(false, false))
  render(field(true, true))
  expect(document.activeElement).toBe(allow())
})

// The rest of a sentence typed after a request took the message box's place must not be lost.
it('puts what is typed on over an interrupted draft into that draft', () => {
  const key = (name: string): KeyboardEvent =>
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  updateNativeChatComposerDraft('scope', { text: 'fix ' }, 'immediate')
  render(<Composer draft="fix " />)
  container.querySelector('textarea')!.addEventListener('keydown', noteComposerKey, { once: true })
  container.querySelector('textarea')!.dispatchEvent(key(' '))
  render(<Card />)
  for (const name of ['2', ' ', 'l', 'x', 'Backspace', 'i', 'n', 'e', 's']) {
    act(() => void document.activeElement!.dispatchEvent(key(name)))
  }
  expect(readNativeChatComposerDraft('scope').text).toBe('fix 2 lines')
})
