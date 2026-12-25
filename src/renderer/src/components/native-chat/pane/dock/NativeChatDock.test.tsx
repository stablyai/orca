// @vitest-environment happy-dom

import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeChatDock } from './NativeChatDock'
import * as dockFit from './native-chat-dock-fit'
import { NATIVE_CHAT_DOCK_FIT_ATTRIBUTE } from './native-chat-dock-fit'

// Records what each fit watcher observes and whether it was torn down.
type Watcher = {
  observed: Element[]
  disconnected: boolean
  callback: ResizeObserverCallback
  observer: ResizeObserver
}
const watchers: Watcher[] = []

beforeEach(() => {
  watchers.length = 0
  vi.stubGlobal(
    'ResizeObserver',
    class implements ResizeObserver {
      private readonly watcher: Watcher
      constructor(callback: ResizeObserverCallback) {
        this.watcher = {
          observed: [],
          disconnected: false,
          callback,
          observer: this
        }
        watchers.push(this.watcher)
      }
      observe(target: Element): void {
        this.watcher.observed.push(target)
      }
      unobserve(): void {}
      disconnect(): void {
        this.watcher.disconnected = true
      }
    }
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function pane(shown: boolean): React.JSX.Element {
  return (
    <div data-native-chat-root="true">
      <NativeChatDock shown={shown}>
        <div>Message box</div>
      </NativeChatDock>
    </div>
  )
}

const dock = (): Element | null => document.querySelector('[data-native-chat-dock]')
const root = (): Element => document.querySelector('[data-native-chat-root]')!
const live = () => watchers.filter((watcher) => !watcher.disconnected)

it('starts fitting a dock that first mounts hidden once it is shown', () => {
  const view = render(pane(false))
  expect(dock()).toBeNull()
  expect(watchers).toHaveLength(0)
  view.rerender(pane(true))
  expect(live()).toHaveLength(1)
  expect(live()[0]!.observed).toContain(dock())
})

it('stops fitting a hidden dock, clears its level, and fits it again when shown', () => {
  const view = render(pane(true))
  expect(live()).toHaveLength(1)
  root().setAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE, 'queue composer')
  view.rerender(pane(false))
  expect(live()).toHaveLength(0)
  expect(root().hasAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe(false)
  view.rerender(pane(true))
  expect(live()).toHaveLength(1)
  expect(live()[0]!.observed).toContain(dock())
})

it('avoids duplicate dock-fit passes for uncapped answer fields while keeping capped composer input refits', async () => {
  render(
    <div data-native-chat-root="true">
      <NativeChatDock shown>
        <textarea data-native-chat-answer-field="" data-native-chat-dock-content="" />
        <textarea data-composer-field="" />
      </NativeChatDock>
    </div>
  )
  const answer = document.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
  const composer = document.querySelector<HTMLTextAreaElement>('[data-composer-field]')!
  root().setAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE, 'queue composer card')

  const fitSpy = vi.spyOn(dockFit, 'runNativeChatDockFit').mockReturnValue(3)

  // Shrinking an uncapped answer field from line 20 to 19 triggers only the ResizeObserver pass, not input.
  let answerHeight = 400
  vi.spyOn(answer, 'scrollHeight', 'get').mockImplementation(() => answerHeight)
  const watcher = live()[0]!
  const triggerResize = (target: Element, height: number): void => {
    const boxSize: ResizeObserverSize = { blockSize: height, inlineSize: 300 }
    const entry: ResizeObserverEntry = {
      target,
      contentRect: new DOMRectReadOnly(0, 0, 300, height),
      borderBoxSize: [boxSize],
      contentBoxSize: [boxSize],
      devicePixelContentBoxSize: [boxSize]
    }
    watcher.callback([entry], watcher.observer)
  }
  triggerResize(answer, 400)
  fitSpy.mockClear()

  answerHeight = 380
  answer.dispatchEvent(new Event('input', { bubbles: true }))
  await Promise.resolve()
  expect(fitSpy).not.toHaveBeenCalled()

  triggerResize(answer, 380)
  expect(fitSpy).toHaveBeenCalledTimes(1)
  expect(fitSpy).toHaveBeenLastCalledWith(root(), dock(), 0)

  // Capped composer fields keep their box height, so input scrollHeight shrinks must still schedule a fit pass.
  fitSpy.mockClear()
  let composerScroll = 160
  vi.spyOn(composer, 'scrollHeight', 'get').mockImplementation(() => composerScroll)
  composer.dispatchEvent(new Event('input', { bubbles: true }))
  await Promise.resolve()
  expect(fitSpy).toHaveBeenCalledTimes(1)
  composerScroll = 120
  composer.dispatchEvent(new Event('input', { bubbles: true }))
  await Promise.resolve()
  expect(fitSpy).toHaveBeenCalledTimes(2)
  expect(fitSpy).toHaveBeenLastCalledWith(root(), dock(), 0)
})
