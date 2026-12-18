// @vitest-environment happy-dom

import React, { StrictMode, useState } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { NativeChatFollowUpBehavior } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import SidebarToolbar from '../../../sidebar/chrome/SidebarToolbar'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function Composer({
  interrupt,
  initialDraft = '',
  onSend,
  steerHead,
  chordSteersHead = false,
  alternateSend
}: {
  interrupt: () => void
  initialDraft?: string
  onSend?: (intent?: NativeChatComposerSendIntent) => void
  steerHead?: () => boolean
  chordSteersHead?: boolean
  alternateSend?: NativeChatFollowUpBehavior
}): React.JSX.Element {
  const [draft, setDraft] = useState(initialDraft)
  const onKeyDown = useNativeChatComposerKeyDown({
    autocomplete: { mode: 'none' },
    mentionFiles: { files: [], loading: false, failed: false },
    completeMention: () => {},
    activeSuggestion: 0,
    draft,
    isComposing: () => false,
    completePickerItem: () => {},
    dispatchPickerCommand: () => {},
    dismissPicker: () => {},
    interrupt,
    send: (intent) => {
      onSend?.(intent)
      setDraft('')
    },
    steerHead,
    chordSteersHead,
    alternateSend,
    setActiveSuggestion: () => {},
    setDraft,
    setCaret: () => {}
  })
  return <textarea aria-label="Message" value={draft} onChange={() => {}} onKeyDown={onKeyDown} />
}

it('stops a running turn on Escape while the "board moved" hint shows', () => {
  useAppStore.setState({
    persistedUIReady: true,
    featureInteractions: { 'workspace-board': { firstInteractedAt: 1, interactionCount: 1 } },
    workspaceBoardUsedBeforeLaunch: true
  })
  const interrupt = vi.fn()
  render(
    <StrictMode>
      <TooltipProvider>
        <SidebarToolbar workspaceBoardOpen={false} onWorkspaceBoardToggle={() => {}} />
        <Composer interrupt={interrupt} />
      </TooltipProvider>
    </StrictMode>
  )
  // Matches the hint bubble, or the forced-open tooltip it replaced.
  const hint = Array.from(
    document.querySelectorAll('[data-workspace-board-moved-hint], [data-slot="tooltip-content"]')
  ).find((bubble) => bubble.textContent?.includes('Workspace board moved to the bottom bar'))
  expect(hint).toBeDefined()
  expect(hint?.getAttribute('data-state')).not.toBe('closed')

  const composer = screen.getByRole('textbox', { name: 'Message' })
  composer.focus()
  act(() => {
    composer.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
  })
  expect(interrupt).toHaveBeenCalledTimes(1)
})

it('blocks empty-composer steer after Mod+Enter queues a draft until a fresh modifier press', () => {
  const onSend = vi.fn()
  const steerHead = vi.fn(() => true)
  render(
    <Composer
      interrupt={() => {}}
      initialDraft="queued draft"
      onSend={onSend}
      steerHead={steerHead}
      chordSteersHead
      alternateSend="queue"
    />
  )
  const composer = screen.getByRole('textbox', { name: 'Message' })
  const mac = isMacPlatform()
  const modKey = mac ? 'Meta' : 'Control'
  const modFlag = mac ? { metaKey: true } : { ctrlKey: true }
  const press = (init: KeyboardEventInit) =>
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      )
    })

  // First Mod+Enter queues the draft.
  press({ key: 'Enter', ...modFlag })
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(onSend).toHaveBeenCalledWith({ alternate: true })
  expect(steerHead).not.toHaveBeenCalled()

  // Same hold on the now-empty composer does not steer, even after a repeat modifier keydown.
  press({ key: 'Enter', ...modFlag })
  press({ key: modKey, ...modFlag, repeat: true })
  press({ key: 'Enter', ...modFlag })
  expect(steerHead).not.toHaveBeenCalled()

  // A fresh modifier press clears the latch; Mod+Enter steers once, and a repeat does nothing.
  press({ key: modKey, ...modFlag, repeat: false })
  press({ key: 'Enter', ...modFlag })
  press({ key: 'Enter', ...modFlag, repeat: true })
  expect(steerHead).toHaveBeenCalledTimes(1)
})
