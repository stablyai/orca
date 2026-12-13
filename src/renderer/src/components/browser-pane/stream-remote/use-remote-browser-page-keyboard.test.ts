// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createElement, useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ComposingKeyboardProxy } from '@/lib/text-input/ime/composing-keyboard-proxy'
import {
  buildRemoteClipboardCommandExpression,
  readRemoteClipboardCommandResult
} from '../../../../../shared/browser/runtime/remote-browser-clipboard-command'
import { createHarness } from './remote-browser-stream-lifecycle-test-harness'

const calls = vi.hoisted((): { method: string; params: Record<string, unknown> }[] => [])
const evalReply = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: { inReach: true, handled: true }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })
    return { result: JSON.stringify(evalReply.current) }
  }
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ keybindings: {} }) } }))

const { useRemoteBrowserPageKeyboard } = await import('./use-remote-browser-page-keyboard')

beforeEach(() => {
  calls.length = 0
  evalReply.current = { inReach: true, handled: true }
})

afterEach(() => {
  cleanup()
})

function renderLazyProxyPage(options?: { pickerAvailable?: boolean; onGrabToggle?: () => void }): {
  mountProxy: () => HTMLTextAreaElement
  flush: () => Promise<void>
} {
  const { lifecycle } = createHarness()
  lifecycle.tokens.setRemotePage('page')
  const queued: Promise<void>[] = []
  let showProxy = (): void => {}

  function StreamedPage() {
    const keyboardProxyRef = useRef<HTMLTextAreaElement | null>(null)
    const [hasFrame, setHasFrame] = useState(false)
    showProxy = () => setHasFrame(true)
    const keyboard = useRemoteBrowserPageKeyboard({
      pickerAvailable: options?.pickerAvailable ?? false,
      onGrabToggle: options?.onGrabToggle,
      runtimeTarget: () => ({ kind: 'environment', environmentId: 'env-1' }),
      lifecycle,
      runtimeWorktree: 'wt',
      keyboardProxyRef,
      enqueueRemoteInput: (operation) => {
        const run = operation()
        queued.push(run)
        return run
      },
      createRemoteOperationToken: (pageId) => lifecycle.tokens.createOperationToken(pageId),
      isCurrentRemoteOperationToken: (token) => lifecycle.tokens.isCurrent(token),
      closeMissingRemotePage: vi.fn(),
      scheduleRemoteTabInfoRefresh: vi.fn(),
      setPaneNotice: vi.fn(),
      closeSelectPopupForPageInput: vi.fn(),
      readSelectPopupAfterKey: vi.fn()
    })

    if (!hasFrame) {
      return createElement('div', { 'data-testid': 'waiting' })
    }
    return createElement(ComposingKeyboardProxy, {
      ref: keyboard.attachKeyboardProxy,
      id: 'proxy',
      onKeyDown: keyboard.handleRemoteScreenshotKeyDown,
      onKeyUp: keyboard.handleRemoteScreenshotKeyUp,
      onBlur: keyboard.handleRemoteScreenshotBlur,
      onPaste: keyboard.handleRemoteScreenshotPaste,
      onCompositionEnd: keyboard.handleRemoteKeyboardProxyText,
      onInput: keyboard.handleRemoteKeyboardProxyText
    })
  }

  const view = render(createElement(StreamedPage))
  expect(view.getByTestId('waiting')).toBeTruthy()

  return {
    mountProxy() {
      act(() => showProxy())
      const node = view.container.querySelector('#proxy')
      if (!(node instanceof HTMLTextAreaElement)) {
        throw new Error('Expected ComposingKeyboardProxy to render a textarea')
      }
      node.dataset.browserKeyboardProxy = ''
      node.focus()
      return node
    },
    async flush() {
      await Promise.all(queued.splice(0))
    }
  }
}

it('pastes only the plain text into a streamed page, even when the clipboard carries markup and files', async () => {
  const { mountProxy, flush } = renderLazyProxyPage()
  const proxy = mountProxy()
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', 'plain')
  clipboardData.setData('text/html', '<b>rich</b>')
  clipboardData.items.add(new File([new Uint8Array(8)], 'shot.png', { type: 'image/png' }))
  fireEvent(proxy, new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  await flush()

  expect(calls).toEqual([
    {
      method: 'browser.keyboardInsertText',
      params: { worktree: 'wt', page: 'page', text: 'plain' }
    }
  ])
})

it('forwards Android IME 229 beforeinput Backspace, Delete, and Enter on an empty late-mounted proxy without literal newlines', async () => {
  const { mountProxy, flush } = renderLazyProxyPage()
  const proxy = mountProxy()

  const backspaceBeforeInput = new InputEvent('beforeinput', {
    inputType: 'deleteContentBackward',
    bubbles: true,
    cancelable: true
  })
  fireEvent.keyDown(proxy, { key: 'Unidentified', keyCode: 229 })
  fireEvent(proxy, backspaceBeforeInput)
  fireEvent.keyUp(proxy, { key: 'Unidentified', keyCode: 229 })
  expect(backspaceBeforeInput.defaultPrevented).toBe(true)

  const deleteBeforeInput = new InputEvent('beforeinput', {
    inputType: 'deleteContentForward',
    bubbles: true,
    cancelable: true
  })
  fireEvent.keyDown(proxy, { key: 'Unidentified', keyCode: 229 })
  fireEvent(proxy, deleteBeforeInput)
  fireEvent.keyUp(proxy, { key: 'Unidentified', keyCode: 229 })
  expect(deleteBeforeInput.defaultPrevented).toBe(true)

  // Non-cancelable insertLineBreak that still inserts '\n' must not also forward keyboardInsertText('\n').
  const lineBreakBeforeInput = new InputEvent('beforeinput', {
    inputType: 'insertLineBreak',
    bubbles: true,
    cancelable: false
  })
  fireEvent.keyDown(proxy, { key: 'Unidentified', keyCode: 229 })
  fireEvent(proxy, lineBreakBeforeInput)
  proxy.value = '\n'
  fireEvent(proxy, new InputEvent('input', { inputType: 'insertLineBreak', bubbles: true }))
  fireEvent.keyUp(proxy, { key: 'Unidentified', keyCode: 229 })
  expect(proxy.value).toBe('')

  const paragraphBeforeInput = new InputEvent('beforeinput', {
    inputType: 'insertParagraph',
    bubbles: true,
    cancelable: true
  })
  fireEvent.keyDown(proxy, { key: 'Unidentified', keyCode: 229 })
  fireEvent(proxy, paragraphBeforeInput)
  fireEvent.keyUp(proxy, { key: 'Unidentified', keyCode: 229 })
  expect(paragraphBeforeInput.defaultPrevented).toBe(true)

  await flush()

  expect(calls).toEqual([
    { method: 'browser.keypress', params: { worktree: 'wt', page: 'page', key: 'Backspace' } },
    { method: 'browser.keypress', params: { worktree: 'wt', page: 'page', key: 'Delete' } },
    {
      method: 'browser.keypress',
      params: { worktree: 'wt', page: 'page', key: 'Enter', captureClipboard: true }
    },
    {
      method: 'browser.keypress',
      params: { worktree: 'wt', page: 'page', key: 'Enter', captureClipboard: true }
    }
  ])
})

it('does not double-send when a non-229 keydown already forwarded Backspace or Enter before beforeinput', async () => {
  const { mountProxy, flush } = renderLazyProxyPage()
  const proxy = mountProxy()

  fireEvent.keyDown(proxy, { key: 'Backspace', code: 'Backspace', keyCode: 8 })
  const dupBackspace = new InputEvent('beforeinput', {
    inputType: 'deleteContentBackward',
    bubbles: true,
    cancelable: true
  })
  fireEvent(proxy, dupBackspace)
  fireEvent.keyUp(proxy, { key: 'Backspace', code: 'Backspace', keyCode: 8 })
  expect(dupBackspace.defaultPrevented).toBe(true)

  fireEvent.keyDown(proxy, { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true })
  const dupEnter = new InputEvent('beforeinput', {
    inputType: 'insertLineBreak',
    bubbles: true,
    cancelable: false
  })
  fireEvent(proxy, dupEnter)
  proxy.value = '\n'
  fireEvent(proxy, new InputEvent('input', { inputType: 'insertLineBreak', bubbles: true }))
  fireEvent.keyUp(proxy, { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true })
  expect(proxy.value).toBe('')

  // After keyup resets the guard, a bare soft-keyboard beforeinput still forwards Backspace.
  fireEvent(
    proxy,
    new InputEvent('beforeinput', {
      inputType: 'deleteContentBackward',
      bubbles: true,
      cancelable: true
    })
  )

  await flush()

  expect(calls).toEqual([
    { method: 'browser.keypress', params: { worktree: 'wt', page: 'page', key: 'Backspace' } },
    { method: 'browser.keypress', params: { worktree: 'wt', page: 'page', key: 'Shift+Enter' } },
    { method: 'browser.keypress', params: { worktree: 'wt', page: 'page', key: 'Backspace' } }
  ])
})

it('holds mid-composition input and edits in the proxy even when mobile omits InputEvent.isComposing', async () => {
  const { mountProxy, flush } = renderLazyProxyPage()
  const proxy = mountProxy()

  fireEvent.compositionStart(proxy)
  expect('composing' in proxy.dataset).toBe(true)

  const composingBackspace = new InputEvent('beforeinput', {
    inputType: 'deleteContentBackward',
    bubbles: true,
    cancelable: true
  })
  fireEvent(proxy, composingBackspace)
  expect(composingBackspace.defaultPrevented).toBe(false)

  proxy.value = 'ni'
  fireEvent(proxy, new InputEvent('input', { inputType: 'insertText', bubbles: true }))
  await flush()
  expect(calls).toEqual([])
  expect(proxy.value).toBe('ni')

  proxy.value = '你'
  fireEvent.compositionEnd(proxy)
  await flush()
  expect(proxy.value).toBe('')
  expect(calls).toEqual([
    { method: 'browser.keyboardInsertText', params: { worktree: 'wt', page: 'page', text: '你' } }
  ])

  // Non-empty non-composing proxy keeps its own edit instead of forwarding a keypress.
  proxy.value = 'abc'
  const populatedDelete = new InputEvent('beforeinput', {
    inputType: 'deleteContentBackward',
    bubbles: true,
    cancelable: true
  })
  fireEvent(proxy, populatedDelete)
  await flush()
  expect(populatedDelete.defaultPrevented).toBe(false)
  expect(calls).toHaveLength(1)
})

it('triggers grab on Mod+C when the streamed page reports no selection, and copies when text is selected', async () => {
  const writeClipboardText = vi.fn(async () => {})
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { writeClipboardText } }
  })
  const onGrabToggle = vi.fn()
  const { mountProxy, flush } = renderLazyProxyPage({ pickerAvailable: true, onGrabToggle })
  const proxy = mountProxy()
  const isMac = navigator.userAgent.includes('Mac')
  const modInit = isMac ? { metaKey: true } : { ctrlKey: true }

  evalReply.current = { text: '', grabEligible: true }
  fireEvent.keyDown(proxy, { key: 'c', code: 'KeyC', ...modInit })
  await flush()
  expect(onGrabToggle).toHaveBeenCalledTimes(1)
  expect(writeClipboardText).not.toHaveBeenCalled()

  evalReply.current = { text: 'selected copy', grabEligible: false }
  fireEvent.keyDown(proxy, { key: 'c', code: 'KeyC', ...modInit })
  await flush()
  expect(onGrabToggle).toHaveBeenCalledTimes(1)
  expect(writeClipboardText).toHaveBeenCalledWith('selected copy')
})

it('computes grabEligible from the post-keydown focused element when page handlers move focus', () => {
  const input = document.createElement('input')
  document.body.append(input)
  const chord = { key: 'c', code: 'KeyC', keyCode: 67, which: 67, metaKey: true }
  const expr = buildRemoteClipboardCommandExpression('copy', chord, 'cut-1')
  const runInPage = () =>
    readRemoteClipboardCommandResult({ result: new Function(`return ${expr}`)() })

  expect(runInPage().grabEligible).toBe(true)

  const moveFocus = (): void => {
    input.focus()
  }
  document.body.addEventListener('keydown', moveFocus)
  try {
    expect(runInPage().grabEligible).toBe(false)
  } finally {
    document.body.removeEventListener('keydown', moveFocus)
    input.remove()
  }
})
