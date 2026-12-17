// @vitest-environment happy-dom

import React, { StrictMode, useRef, useState } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { NativeChatFollowUpBehavior } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import SidebarToolbar from '../../../sidebar/chrome/SidebarToolbar'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import { useNativeChatSteerChordPreview } from '../controls/use-native-chat-steer-chord-preview'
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
  const root = useRef<HTMLDivElement>(null)
  const send = (intent?: NativeChatComposerSendIntent) => {
    onSend?.(intent)
    setDraft('')
  }
  const steerChord = useNativeChatSteerChordPreview(
    root,
    { alternateSend, hasDraft: draft.trim() !== '', chordSteersHead },
    steerHead,
    send,
    false
  )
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
    send,
    steerHead,
    chordSteersHead,
    alternateSend,
    chordHold: steerChord.hold,
    setActiveSuggestion: () => {},
    setDraft,
    setCaret: () => {}
  })
  return (
    <div ref={root}>
      <textarea
        data-native-chat-prompt-editor="true"
        aria-label="Message"
        value={draft}
        onChange={() => {}}
        onKeyDown={onKeyDown}
      />
    </div>
  )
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

it('blocks empty-composer steer after Mod+Enter queues a draft until the hold ends', () => {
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
  const press = (init: KeyboardEventInit, type: 'keydown' | 'keyup' = 'keydown') =>
    act(() => {
      composer.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
    })

  // First Mod+Enter queues the draft.
  press({ key: modKey, ...modFlag })
  press({ key: 'Enter', ...modFlag })
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(onSend).toHaveBeenCalledWith({ alternate: true })
  expect(steerHead).not.toHaveBeenCalled()

  // Same hold on the now-empty composer does not steer, even after a repeat modifier keydown.
  press({ key: 'Enter', ...modFlag })
  press({ key: modKey, ...modFlag, repeat: true })
  press({ key: 'Enter', ...modFlag })
  expect(steerHead).not.toHaveBeenCalled()

  // Window blur (e.g. Cmd+Tab away and back) ends the hold so the next empty Mod+Enter steers.
  act(() => {
    window.dispatchEvent(new Event('blur'))
  })
  press({ key: 'Enter', ...modFlag })
  press({ key: 'Enter', ...modFlag, repeat: true })
  expect(steerHead).toHaveBeenCalledTimes(1)
})
