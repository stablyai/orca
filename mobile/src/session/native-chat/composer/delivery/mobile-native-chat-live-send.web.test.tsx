// @vitest-environment happy-dom
import { act, createRef, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TextInputInstance } from 'react-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', async () => ({
  ...(await vi.importActual<object>('react-native-web')),
  TurboModuleRegistry: { get: () => null }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native-reanimated', async () => {
  const { View } = await vi.importActual<{ View: unknown }>('react-native-web')
  const known: Record<string, unknown> = {
    default: { View, createAnimatedComponent: (component: unknown) => component },
    Easing: { bezier: () => (t: number) => t },
    ReduceMotion: { System: 'system' },
    useSharedValue: (value: unknown) => ({ value })
  }
  // Every other worklet helper is inert here: no animation runs in these tests.
  return new Proxy(known, {
    get: (target, name) =>
      name in target ? Reflect.get(target, name) : name === 'then' ? undefined : (v: unknown) => v,
    has: () => true
  })
})
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  const isIcon = (name: string | symbol) => /^[A-Z]/.test(String(name))
  return new Proxy(
    {},
    { get: (_, name) => (isIcon(name) ? Icon : undefined), has: (_, name) => isIcon(name) }
  )
})
vi.mock('react-native-gesture-handler', () => {
  const chain: object = new Proxy(
    {},
    { get: (_, name) => (name === 'then' ? undefined : () => chain) }
  )
  const Children = ({ children }: { children?: ReactNode }) => children
  return { Gesture: chain, GestureDetector: Children, GestureHandlerRootView: Children }
})
// Native-only modules the composer's tree imports but never calls while typing and sending.
const { stub } = vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false })
  const fn = (): undefined => undefined
  const stub = (): object =>
    new Proxy({}, { get: (_, name) => (name === 'then' ? undefined : fn), has: () => true })
  return { stub }
})
vi.mock('react-native-safe-area-context', stub)
vi.mock('expo-router', stub)
vi.mock('expo-modules-core', stub)
vi.mock('expo-file-system', stub)
vi.mock('expo-document-picker', stub)
vi.mock('expo-image-picker', stub)
vi.mock('expo-clipboard', stub)
vi.mock('expo-constants', stub)
vi.mock('expo-network', stub)
vi.mock('expo-notifications', stub)
vi.mock('expo-linking', stub)
vi.mock('react-native-webview', stub)
vi.mock('expo-secure-store', stub)
vi.mock('expo-task-manager', stub)
vi.mock('expo-keep-awake', stub)
vi.mock('expo-router/build/getLinkingConfig', stub)
vi.mock('expo-router/build/global-state/getRouteInfoFromState', stub)
vi.mock('expo-router/build/global-state/routerConfigContext', stub)
vi.mock('expo-router/build/link/getStateForHref', stub)
// Vitest resolves no platform extensions; the phone composer runs the web field.
vi.mock(
  '../field/MobileNativeChatComposerField',
  () => import('../field/MobileNativeChatComposerField.web')
)
vi.mock('../../../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => false
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en', languageTag: 'en-US' }]
}))

import { MobileBotItemCommentBox } from '../../../../bots/items/MobileBotItemCommentBox'
import { makeTestBotItem } from '../../../../../../src/shared/bots/bot-item.test-fixture'
import type { BotItemReplyMarkState } from '../../../../../../src/shared/bots/bot-item-reply-target'
import { MobileNativeChatComposer } from '../MobileNativeChatComposer'

// An IME writes the textarea natively, past the value setter React tracks, and fires no input.
const nativeSet = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
function imeWrite(field: HTMLTextAreaElement, text: string): void {
  nativeSet.call(field, text)
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const field = () => host.querySelector('textarea')!

// The user is typing, so the field already has focus when the IME acts.
function type(text: string): void {
  act(() => field().focus())
  act(() => {
    imeWrite(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

// A click, not a focus move: a blur would reconcile first and hide a missing send-time read.
function pressWithoutBlur(label: string): void {
  const button = host.querySelector<HTMLElement>(`:not(textarea)[aria-label="${label}"]`)!
  expect(document.activeElement).toBe(field())
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(document.activeElement).toBe(field())
}

// The IME's edit moves the caret; Chrome aims selectionchange at the field, WebKit at the document.
function imeWriteMovingCaret(text: string, at: EventTarget): void {
  act(() => {
    imeWrite(field(), text)
    at.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
}

let draft = ''
function Chat({ onSend }: { onSend: (text: string) => Promise<boolean> }) {
  const [value, setValue] = useState('')
  draft = value
  return (
    <MobileNativeChatComposer
      value={value}
      onChangeText={setValue}
      onSend={onSend}
      sendSurfaceId="surface"
      getSendCompletionGeneration={() => 0}
      getComposerEditGeneration={() => 0}
    />
  )
}

describe('chat composer send', () => {
  it('sends the text the field shows after a DOM-only IME rewrite', () => {
    const onSend = vi.fn(async () => true)
    act(() => root.render(<Chat onSend={onSend} />))
    type('你好')
    imeWrite(field(), '你好，这是一段很长的听写内容。')
    pressWithoutBlur('Send message')
    expect(onSend).toHaveBeenCalledWith('你好，这是一段很长的听写内容。')
  })

  it('sends nothing when a DOM-only deletion emptied the field', () => {
    const onSend = vi.fn(async () => true)
    act(() => root.render(<Chat onSend={onSend} />))
    type('你好')
    imeWrite(field(), ' ')
    pressWithoutBlur('Send message')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps a DOM-only deletion through the re-render its caret move causes', () => {
    const onSend = vi.fn(async (_text: string) => true)
    act(() => root.render(<Chat onSend={onSend} />))
    type('你好')
    imeWriteMovingCaret(' ', field())
    // Then layout re-renders the composer, as its content-size handler does in a browser.
    act(() => root.render(<Chat onSend={async (text) => onSend(text)} />))
    expect(field().value).toBe(' ')
    pressWithoutBlur('Send message')
    expect(onSend).not.toHaveBeenCalled()
  })
})

describe('bot item comment send', () => {
  function Comment({ uid, onSend }: { uid: string; onSend: (text: string) => null }) {
    return (
      <QueryClientProvider client={new QueryClient()}>
        <MobileBotItemCommentBox
          client={null}
          hostKey="host"
          hostId="host"
          bot={{ id: 'bot', folderWorkspaceId: 'folder', agent: 'claude' }}
          item={makeTestBotItem(1, { uid })}
          online
          hostName="Host"
          replyMark={
            { hidden: false, hide: () => {}, show: () => {} } satisfies BotItemReplyMarkState
          }
          attachTo={null}
          onSend={onSend}
          showToast={() => {}}
          fieldRef={createRef<TextInputInstance>()}
        />
      </QueryClientProvider>
    )
  }

  it('sends the text the field shows after a DOM-only IME rewrite', () => {
    const onSend = vi.fn(() => null)
    act(() => root.render(<Comment uid="rewrite" onSend={onSend} />))
    type('你好')
    imeWrite(field(), '你好，这是一段很长的听写内容。')
    pressWithoutBlur('Comment')
    expect(onSend).toHaveBeenCalledWith('你好，这是一段很长的听写内容。', [], null, [])
  })

  it('sends nothing when a DOM-only deletion emptied the field', () => {
    const onSend = vi.fn(() => null)
    act(() => root.render(<Comment uid="deletion" onSend={onSend} />))
    type('你好')
    imeWrite(field(), ' ')
    pressWithoutBlur('Comment')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps a DOM-only rewrite through the re-render its caret move causes', () => {
    const onSend = vi.fn(() => null)
    act(() => root.render(<Comment uid="caret" onSend={onSend} />))
    type('你好')
    // React's own select handling re-renders the field on this caret move.
    imeWriteMovingCaret('你好，这是一段很长的听写内容。', document)
    expect(field().value).toBe('你好，这是一段很长的听写内容。')
    pressWithoutBlur('Comment')
    expect(onSend).toHaveBeenCalledWith('你好，这是一段很长的听写内容。', [], null, [])
  })
})

it('folds a DOM-only change in when the field blurs', () => {
  act(() => root.render(<Chat onSend={vi.fn(async () => true)} />))
  type('你好')
  imeWrite(field(), '你好世界')
  act(() => field().blur())
  expect(draft).toBe('你好世界')
})
