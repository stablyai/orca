import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatComposer } from './NativeChatComposer'
import { useEffect, useRef, useState } from 'react'
import { useNativeChatTextDirection } from './controls/native-chat-text-direction-preference'
import { NativeChatPromptEditor } from './editor/NativeChatPromptEditor'
import type { NativeChatComposerInput } from './editor/native-chat-composer-input'

function SuggestedPlaceholder(): React.JSX.Element {
  const input = useRef<NativeChatComposerInput>(null)
  const [placeholder, setPlaceholder] = useState('Ask anything')
  return (
    <div className="native-chat-appearance p-4">
      <NativeChatPromptEditor
        inputRef={input}
        initialValue=""
        disabled={false}
        placeholder={placeholder}
        onChange={() => {}}
        onSelect={() => {}}
      />
      <button onClick={() => setPlaceholder('Next: ادامهٔ کار را با بررسی نتیجه شروع کنیم؟')}>
        Persian suggestion
      </button>
      <button onClick={() => setPlaceholder('Ask anything')}>English hint</button>
      <button
        onClick={() => {
          if (input.current) {
            input.current.value = 'Hello world'
          }
        }}
      >
        Type English
      </button>
      <button
        onClick={() => {
          if (input.current) {
            input.current.value = ''
          }
        }}
      >
        Clear draft
      </button>
    </div>
  )
}

export const automaticSuggestion = defineFixture({
  width: 360,
  render: () => <SuggestedPlaceholder />,
  interact: async (frame) => {
    const buttons = frame.querySelectorAll('button')
    const editor = frame.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')!
    async function check(direction: 'ltr' | 'rtl', empty: boolean): Promise<void> {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      const paragraph = editor.querySelector('p')!
      if (
        getComputedStyle(paragraph).direction !== direction ||
        editor.scrollWidth > editor.clientWidth + 2 ||
        Boolean(paragraph.classList.contains('is-editor-empty')) !== empty
      ) {
        throw new Error(`Wrong suggestion/draft direction: expected ${direction}, empty=${empty}`)
      }
    }
    await check('ltr', true)
    buttons[0].click()
    await check('rtl', true)
    buttons[2].click()
    await check('ltr', false)
    buttons[0].click()
    await check('ltr', false)
    buttons[3].click()
    await check('rtl', true)
    buttons[1].click()
    await check('ltr', true)
    buttons[0].click()
    await check('rtl', true)
  }
})

function Composer(): React.JSX.Element {
  const [, setDirection] = useNativeChatTextDirection()
  // The direction preference is module-level, so later fixtures must get it back on unmount.
  useEffect(() => () => setDirection('auto'), [setDirection])
  return (
    <div className="native-chat-appearance space-y-4 p-4">
      <NativeChatComposer
        terminalTabId="bidi-placeholder"
        paneKey="bidi-placeholder"
        targetPtyId="bidi-placeholder-pty"
        agent="codex"
        canSend
        launchPrompt={{
          placeholder:
            'This is a long placeholder that wraps in a narrow composer for direction checks.',
          onEmptySubmit: () => {}
        }}
      />
    </div>
  )
}
export const preview = defineFixture({ width: 360, render: () => <Composer /> })

const nextFrame = (): Promise<void> =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

async function chooseDirection(frame: HTMLElement, label: string): Promise<void> {
  const trigger = frame.querySelector('button[aria-label^="Text direction:"]')!
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await nextFrame()
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
    .find((item) => item.textContent?.trim() === label)!
    .click()
  await nextFrame()
  await nextFrame()
}

export const rtl = defineFixture({
  width: 360,
  render: () => <Composer />,
  interact: async (frame) => {
    const editor = frame.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')!
    editor.focus()
    await nextFrame()
    await chooseDirection(frame, 'Right to left')
    const paragraph = editor.querySelector('p')!
    const hint = getComputedStyle(paragraph, '::before')
    if (
      getComputedStyle(paragraph).direction !== 'rtl' ||
      !['inline-start', 'right'].includes(hint.cssFloat) ||
      Number.parseFloat(hint.marginInlineEnd) >= 0 ||
      Number.parseFloat(hint.marginInlineStart) !== 0 ||
      editor.scrollWidth - editor.clientWidth > 2
    ) {
      throw new Error('RTL placeholder must follow the caret edge without horizontal overflow')
    }
  }
})
