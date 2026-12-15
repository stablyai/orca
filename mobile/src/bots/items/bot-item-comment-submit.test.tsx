// @vitest-environment happy-dom
import { act, useCallback, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { TextInputInstance } from 'react-native'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

import type { BotItemHeldAnswersLimit } from '../../../../src/shared/bots/bot-item-held-answers'
import type { BotItemCommentSkill } from '../../../../src/shared/bots/bot-items'
import type { Translate } from '../../i18n/mobile-i18n'
import { primaryModifierKey } from '../../platform/keyboard/primary-modifier-key'
import { MobileNativeChatComposerField } from '../../session/native-chat/composer/field/MobileNativeChatComposerField.web'
import type { MobileNativeChatComposerFieldHandle } from '../../session/native-chat/composer/field/mobile-native-chat-composer-field-skill'
import { useMobileNativeChatComposerMenu } from '../../session/native-chat/composer/menus/use-mobile-native-chat-composer-menu'
import {
  botItemCommentDraftKey,
  botItemCommentDrafts,
  writeBotItemCommentDraft
} from './bot-item-comment-drafts'
import { submitBotItemComment } from './bot-item-comment-submit'

const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set

function compositionEvent(
  type: 'compositionstart' | 'compositionupdate' | 'compositionend',
  data: string
): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true })
  Object.defineProperty(event, 'data', { value: data })
  return event
}

function setTextareaValueSilently(textarea: HTMLTextAreaElement, next: string): void {
  if (!valueSetter) {
    throw new Error('HTMLTextAreaElement value setter unavailable')
  }
  valueSetter.call(textarea, next)
}

const translate: Translate = (_key, fallback, options) => {
  if (!fallback) {
    return ''
  }
  return fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
}

const roots: Root[] = []
const containers: HTMLElement[] = []
const draftKeys: string[] = []

function mountCommentField(
  onSend: (
    text: string,
    paths: readonly string[],
    replyingTo: string | null,
    skills: readonly BotItemCommentSkill[]
  ) => BotItemHeldAnswersLimit | null,
  initialDraft = 'A'
) {
  const key = botItemCommentDraftKey('host-1', `item-${draftKeys.length + 1}`)
  draftKeys.push(key)
  writeBotItemCommentDraft(key, initialDraft)

  let triggerSubmit: (() => void) | null = null
  const errors: string[] = []

  function Harness() {
    const [text, setTextState] = useState(() => botItemCommentDrafts.get(key) ?? '')
    const inputRef = useRef<TextInputInstance>(null)
    const fieldHandleRef = useRef<MobileNativeChatComposerFieldHandle | null>(null)
    const setText = useCallback(
      (next: string) => {
        setTextState(next)
        writeBotItemCommentDraft(key, next)
      },
      [key]
    )
    const menu = useMobileNativeChatComposerMenu({
      value: text,
      onChangeText: setText,
      agent: 'omp',
      structuredCatalog: undefined,
      skillsOnly: true,
      filePaths: [],
      focusField: () => {}
    })
    triggerSubmit = () =>
      submitBotItemComment({
        online: true,
        photosUploading: false,
        micLive: false,
        fieldHandleRef,
        text,
        displayText: menu.display.text,
        reconcileFieldText: menu.reconcileFieldText,
        pickedSkills: [],
        agent: 'omp',
        imagePaths: [],
        replyingTo: null,
        onSend,
        t: translate,
        setError: (message) => errors.push(message),
        clearDraft: () => setText('')
      })
    return (
      <MobileNativeChatComposerField
        ref={inputRef}
        scopeKey={key}
        fieldHandleRef={fieldHandleRef}
        value={menu.display.text}
        skillToken={menu.skillToken}
        multiline
        onChangeText={menu.onFieldChange}
        onKeyboardSubmit={() => triggerSubmit?.()}
      />
    )
  }

  const container = document.createElement('div')
  document.body.append(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<Harness />))
  const node = container.querySelector('textarea')
  if (!(node instanceof HTMLTextAreaElement)) {
    throw new Error('Expected rendered textarea')
  }
  return { key, textarea: node, submit: () => triggerSubmit?.(), errors }
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()
    if (root) {
      act(() => root.unmount())
    }
  }
  while (containers.length > 0) {
    containers.pop()?.remove()
  }
  while (draftKeys.length > 0) {
    const key = draftKeys.pop()
    if (key) {
      botItemCommentDrafts.delete(key)
    }
  }
})

describe('bot-item comment submit with MobileNativeChatComposerField.web', () => {
  it('clears Hangul composition cleanly after accepted submit without restoring the syllable on compositionend', () => {
    const sent: string[] = []
    const { key, textarea } = mountCommentField((text) => {
      sent.push(text)
      return null
    }, 'A')

    act(() => {
      textarea.dispatchEvent(compositionEvent('compositionstart', ''))
      textarea.dispatchEvent(compositionEvent('compositionupdate', '가'))
      setTextareaValueSilently(textarea, 'A가')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(botItemCommentDrafts.get(key)).toBe('A가')

    const primaryModifier = primaryModifierKey()
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          isComposing: true,
          metaKey: primaryModifier === 'Meta',
          ctrlKey: primaryModifier === 'Control',
          bubbles: true
        })
      )
    })
    expect(sent).toEqual(['A가'])
    expect(textarea.value).toBe('')
    expect(botItemCommentDrafts.get(key)).toBeUndefined()

    act(() => {
      textarea.dispatchEvent(compositionEvent('compositionend', '가'))
    })
    expect(textarea.value).toBe('')
    expect(botItemCommentDrafts.get(key)).toBeUndefined()
  })

  it('flushes uncommitted DOM-only composition text on accepted comment submit without leaking', () => {
    const sent: string[] = []
    const { key, textarea, submit } = mountCommentField((text) => {
      sent.push(text)
      return null
    }, 'A')

    act(() => {
      textarea.dispatchEvent(compositionEvent('compositionstart', ''))
      setTextareaValueSilently(textarea, 'A가')
    })

    act(() => {
      submit()
    })
    expect(sent).toEqual(['A가'])
    expect(textarea.value).toBe('')
    expect(botItemCommentDrafts.get(key)).toBeUndefined()

    act(() => {
      textarea.dispatchEvent(compositionEvent('compositionend', '가'))
    })
    expect(textarea.value).toBe('')
    expect(botItemCommentDrafts.get(key)).toBeUndefined()
  })

  it('keeps the composing draft intact when comment submission is rejected', () => {
    const { key, textarea, submit, errors } = mountCommentField(
      () => ({ kind: 'text', max: 100, alone: true }),
      'A'
    )

    act(() => {
      textarea.dispatchEvent(compositionEvent('compositionstart', ''))
      textarea.dispatchEvent(compositionEvent('compositionupdate', '가'))
      setTextareaValueSilently(textarea, 'A가')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })

    act(() => {
      submit()
    })
    expect(errors).toEqual(['A comment takes up to 100 characters. Shorten it and try again.'])
    expect(textarea.value).toBe('A가')
    expect(botItemCommentDrafts.get(key)).toBe('A가')

    act(() => {
      textarea.dispatchEvent(compositionEvent('compositionend', '가'))
    })
    expect(textarea.value).toBe('A가')
    expect(botItemCommentDrafts.get(key)).toBe('A가')
  })
})
