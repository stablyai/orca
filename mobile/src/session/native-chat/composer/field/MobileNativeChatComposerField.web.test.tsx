// @vitest-environment happy-dom
import { act, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { TextInputInstance } from 'react-native'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

import { MobileNativeChatComposerField } from './MobileNativeChatComposerField.web'
import type { MobileNativeChatComposerFieldHandle } from './mobile-native-chat-composer-field-skill'
import { useMobileNativeChatComposerMenu } from '../menus/use-mobile-native-chat-composer-menu'
import { useMobileNativeChatComposerSubmit } from '../delivery/use-mobile-native-chat-composer-send'
import {
  clearMobileNativeChatDraftForSend,
  closeMobileNativeChatTabDraft,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftEditGeneration,
  readMobileNativeChatDraftText,
  useMobileNativeChatDraft
} from '../drafts/mobile-native-chat-draft-store'

const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set

function setTextareaValueSilently(textarea: HTMLTextAreaElement, next: string): void {
  if (!valueSetter) {
    throw new Error('HTMLTextAreaElement value setter unavailable')
  }
  valueSetter.call(textarea, next)
}

function mountField(container: HTMLElement) {
  const root = createRoot(container)
  const render = (props: React.ComponentProps<typeof MobileNativeChatComposerField>) => {
    act(() => {
      root.render(<MobileNativeChatComposerField multiline {...props} />)
    })
  }
  const textarea = (): HTMLTextAreaElement => {
    const node = container.querySelector('textarea')
    if (!(node instanceof HTMLTextAreaElement)) {
      throw new Error('Expected rendered textarea')
    }
    return node
  }
  return { root, render, textarea }
}

const roots: Root[] = []
const containers: HTMLElement[] = []
const draftScopes: string[] = []

function createContainer(): HTMLElement {
  const container = document.createElement('div')
  document.body.append(container)
  containers.push(container)
  return container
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
  while (draftScopes.length > 0) {
    const scope = draftScopes.pop()
    if (scope) {
      closeMobileNativeChatTabDraft(scope)
    }
  }
})

describe('MobileNativeChatComposerField.web IME and pre-send preservation', () => {
  it('keeps composing DOM text intact across unrelated re-renders and commits on compositionend', () => {
    const container = createContainer()
    const { root, render, textarea } = mountField(container)
    roots.push(root)
    const reported: string[] = []
    const onChangeText = (next: string) => reported.push(next)

    render({ value: '前半段', skillToken: null, onChangeText })
    const el = textarea()
    expect(el.value).toBe('前半段')

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      setTextareaValueSilently(el, '前半段后半段')
    })

    // Unrelated re-render with stale value prop (e.g., cursor/layout/transcript update) must not truncate.
    render({ value: '前半段', skillToken: null, onChangeText, placeholder: 'Updated' })
    expect(el.value).toBe('前半段后半段')

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '后半段' }))
    })
    expect(reported).toEqual(['前半段后半段'])
    expect(el.value).toBe('前半段后半段')
  })

  it('reconciles DOM-only edits on blur when compositionend never fires', () => {
    const container = createContainer()
    const { root, render, textarea } = mountField(container)
    roots.push(root)
    const reported: string[] = []
    const onChangeText = (next: string) => reported.push(next)

    render({ value: '前半段', skillToken: null, onChangeText })
    const el = textarea()
    setTextareaValueSilently(el, '前半段后半段')

    act(() => {
      el.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
    })
    expect(reported).toEqual(['前半段后半段'])

    render({ value: '前半段后半段', skillToken: null, onChangeText })
    expect(el.value).toBe('前半段后半段')
  })

  it('clears cleanly after pre-send flush during composition without leaking on trailing events', () => {
    const container = createContainer()
    const { root, render, textarea } = mountField(container)
    roots.push(root)
    const handleRef = createRef<MobileNativeChatComposerFieldHandle | null>()
    const reported: string[] = []
    const onChangeText = (next: string) => reported.push(next)

    render({ value: '前半段', skillToken: null, fieldHandleRef: handleRef, onChangeText })
    const el = textarea()

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      setTextareaValueSilently(el, '前半段后半段')
    })
    expect(handleRef.current?.readLiveValue()).toBe('前半段后半段')

    act(() => {
      handleRef.current?.markSent('前半段后半段')
    })
    render({ value: '', skillToken: null, fieldHandleRef: handleRef, onChangeText })
    expect(el.value).toBe('')

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '后半段' }))
      el.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
    })
    expect(reported).toEqual([])
    expect(el.value).toBe('')
  })

  it('retains only newly composed text when an async clear lands mid-composition', () => {
    const container = createContainer()
    const { root, render, textarea } = mountField(container)
    roots.push(root)
    const handleRef = createRef<MobileNativeChatComposerFieldHandle | null>()
    const reported: string[] = []
    const onChangeText = (next: string) => reported.push(next)

    render({ value: '前半段', skillToken: null, fieldHandleRef: handleRef, onChangeText })
    const el = textarea()

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      setTextareaValueSilently(el, '前半段后半段')
      handleRef.current?.markSent('前半段后半段')
      setTextareaValueSilently(el, '前半段后半段新词')
    })

    render({ value: '', skillToken: null, fieldHandleRef: handleRef, onChangeText })
    expect(el.value).toBe('前半段后半段新词')

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '新词' }))
    })
    expect(el.value).toBe('新词')
    expect(reported).toEqual(['新词'])
  })

  it('reconciles DOM-only text around @Bot mentions before send and clears the draft store', async () => {
    const scope = 'host\0wt\0composer-ime-flush-test'
    draftScopes.push(scope)
    editMobileNativeChatDraft(scope, 'Ask [Bot: Nora](bot:b1) about ')
    const sentPayloads: string[] = []
    const fieldHandleRef = createRef<MobileNativeChatComposerFieldHandle | null>()
    const inputRef: RefObject<TextInputInstance | null> = createRef()
    let triggerSend: (() => Promise<void>) | null = null

    function ComposerHarness() {
      const value = useMobileNativeChatDraft(scope)
      const menu = useMobileNativeChatComposerMenu({
        value,
        onChangeText: (next) => editMobileNativeChatDraft(scope, next),
        agent: null,
        structuredCatalog: undefined,
        filePaths: [],
        focusField: () => {}
      })
      const submit = useMobileNativeChatComposerSubmit({
        fieldHandleRef,
        value,
        displayText: menu.display.text,
        attachmentCount: 0,
        sendBlocked: false,
        editSession: false,
        sendSurfaceId: scope,
        getSendCompletionGeneration: () => 0,
        getComposerEditGeneration: () => readMobileNativeChatDraftEditGeneration(scope),
        onChangeText: (next) => editMobileNativeChatDraft(scope, next),
        reconcileFieldText: menu.reconcileFieldText,
        resetCursor: menu.resetCursor,
        consumeOrcaCommand: () => false,
        consumeBareGoal: () => false,
        sendGoal: (deliver, text, intent) => deliver(text, intent),
        onSend: async (text) => {
          const gen = readMobileNativeChatDraftEditGeneration(scope)
          sentPayloads.push(text)
          clearMobileNativeChatDraftForSend(scope, gen, text)
          return true
        }
      })
      triggerSend = () => submit.handleSend()
      return (
        <MobileNativeChatComposerField
          ref={inputRef}
          fieldHandleRef={fieldHandleRef}
          value={menu.display.text}
          skillToken={menu.skillToken}
          multiline
          onChangeText={menu.onFieldChange}
          selection={menu.pendingSelection ?? undefined}
          onSelectionChange={(e) => menu.onSelectionChange(e.nativeEvent.selection)}
        />
      )
    }

    const container = createContainer()
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<ComposerHarness />))
    const el = container.querySelector('textarea')
    if (!(el instanceof HTMLTextAreaElement)) {
      throw new Error('Expected textarea')
    }
    expect(el.value).toBe('Ask @Nora about ')

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      setTextareaValueSilently(el, 'Ask @Nora about 长消息内容')
    })

    await act(async () => {
      await triggerSend?.()
    })

    expect(sentPayloads).toEqual(['Ask [Bot: Nora](bot:b1) about 长消息内容'])
    expect(readMobileNativeChatDraftText(scope)).toBe('')
    expect(el.value).toBe('')
  })

  it('resets active IME composition and syncs DOM immediately when scopeKey changes', () => {
    const container = createContainer()
    const { root, render, textarea } = mountField(container)
    roots.push(root)
    const handleRef = createRef<MobileNativeChatComposerFieldHandle | null>()
    const reported: string[] = []
    const onChangeText = (next: string) => reported.push(next)

    render({
      scopeKey: 'chat-a',
      value: 'Chat A ',
      skillToken: null,
      fieldHandleRef: handleRef,
      onChangeText
    })
    const el = textarea()
    act(() => {
      el.focus()
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      setTextareaValueSilently(el, 'Chat A 正在输入')
    })

    // Switching chats mid-composition must drop chat-a's DOM text without unmounting the field.
    render({
      scopeKey: 'chat-b',
      value: 'Chat B draft',
      skillToken: null,
      fieldHandleRef: handleRef,
      onChangeText
    })
    expect(textarea()).toBe(el)
    expect(el.value).toBe('Chat B draft')
    expect(handleRef.current?.readLiveValue()).toBe('Chat B draft')

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '正在输入' }))
    })
    expect(reported).toEqual([])
    expect(el.value).toBe('Chat B draft')

    // Even when both old and new chats have empty React values, switching scope clears DOM-only IME text.
    render({
      scopeKey: 'chat-b',
      value: '',
      skillToken: null,
      fieldHandleRef: handleRef,
      onChangeText
    })
    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      setTextareaValueSilently(el, '旧草稿')
    })
    render({
      scopeKey: 'chat-c',
      value: '',
      skillToken: null,
      fieldHandleRef: handleRef,
      onChangeText
    })
    expect(textarea()).toBe(el)
    expect(el.value).toBe('')
    expect(reported).toEqual([])
  })

  it('preserves rejected send draft plus trailing composition when non-empty value is restored mid-composition', () => {
    const container = createContainer()
    const { root, render, textarea } = mountField(container)
    roots.push(root)
    const handleRef = createRef<MobileNativeChatComposerFieldHandle | null>()
    const reported: string[] = []
    const onChangeText = (next: string) => reported.push(next)

    render({
      scopeKey: 'chat-a',
      value: '前半段',
      skillToken: null,
      fieldHandleRef: handleRef,
      onChangeText
    })
    const el = textarea()

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      setTextareaValueSilently(el, '前半段后半段')
      handleRef.current?.markSent('前半段后半段')
      setTextareaValueSilently(el, '前半段后半段新词')
    })

    // Optimistic clear runs while DOM already moved past the sent text -> arms deferred clear.
    render({
      scopeKey: 'chat-a',
      value: '',
      skillToken: null,
      fieldHandleRef: handleRef,
      onChangeText
    })
    expect(el.value).toBe('前半段后半段新词')

    // Delivery is rejected while composition stays open, restoring the non-empty sent draft.
    render({
      scopeKey: 'chat-a',
      value: '前半段后半段',
      skillToken: null,
      fieldHandleRef: handleRef,
      onChangeText
    })
    expect(el.value).toBe('前半段后半段新词')

    act(() => {
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '新词' }))
    })
    expect(el.value).toBe('前半段后半段新词')
    expect(reported).toEqual(['前半段后半段新词'])
  })
})
