// @vitest-environment happy-dom

import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { NO_DICTATION_LIVE_TEXT } from '@/store/slices/dictation/dictation'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../shared/orca-profiles/constants'
import { NativeChatComposerDictationBar } from '../native-chat/composer/controls/NativeChatComposerDictationBar'
import { useNativeChatDictation } from '../native-chat/composer/editor/use-native-chat-dictation'
import {
  followDictationDraft,
  moveDictationDraft,
  registerDictationComposerTarget
} from './dictation-composer-registry'
import {
  DICTATION_CONTROL_EVENT,
  dispatchDictationControl,
  getDictationControlHoldId
} from './dictation-control-events'
import { DictationIndicator } from './DictationIndicator'
import { createDictationHoldOwnership, resetDictationInlineGuards } from './dictation-inline-guards'
import {
  captureDictationInsertionTarget,
  claimInlineDictationHost,
  IDLE_DICTATION_CLOCK,
  publishInlineDictationSession,
  resetInlineDictationStore,
  resolveReadyDictationInsertionTarget,
  startDictationClock,
  transitionDictationClock,
  useInlineDictationSession,
  useIsInlineDictationHosted,
  type DictationInlineSession
} from './dictation-inline-store'
import { createDictationKeptRecording } from './dictation-kept-recording'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'

vi.mock('./speech-model-update-check', () => ({
  loadSpeechCatalog: vi.fn(async () => [])
}))

const SCOPE = 'agent-session:inline-handoff'
const noop = (): void => {}

function DictationHandoffHarness({ session }: { session: DictationInlineSession }) {
  const inlineSession = useInlineDictationSession(SCOPE)
  const inlineHosted = useIsInlineDictationHosted()
  return (
    <TooltipProvider>
      {inlineHosted && inlineSession ? (
        <NativeChatComposerDictationBar
          session={inlineSession}
          sendDisabled={false}
          onSend={noop}
        />
      ) : null}
      <DictationIndicator
        captureLive={session.captureLive}
        recordingStartedAt={session.recordingStartedAt}
        recordingStoppedAt={session.recordingStoppedAt}
        anchor={null}
        failure={session.failure}
        queued={session.queued}
        cleanup={{ cleaning: session.cleaning, notice: null, dismissNotice: noop }}
        setup={null}
        onSetupClose={noop}
      />
    </TooltipProvider>
  )
}

beforeEach(() => {
  resetDictationInlineGuards()
  resetInlineDictationStore()
  useAppStore.setState({
    dictationState: 'idle',
    liveText: NO_DICTATION_LIVE_TEXT
  })
})

afterEach(() => {
  cleanup()
  resetDictationInlineGuards()
  resetInlineDictationStore()
  useAppStore.setState({
    dictationState: 'idle',
    liveText: NO_DICTATION_LIVE_TEXT
  })
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('inline bar to floating pill handoff timer', () => {
  it('keeps the timer at 0:00 across an inline-to-floating handoff after a queued stop', () => {
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(5_000)

    const queuedStop = transitionDictationClock(IDLE_DICTATION_CLOCK, 'stopping')
    const afterCapture = startDictationClock(queuedStop, 'stopping')
    expect(afterCapture).toEqual(IDLE_DICTATION_CLOCK)

    const session: DictationInlineSession = {
      scopeKey: SCOPE,
      captureLive: true,
      recordingStartedAt: afterCapture.startedAt,
      recordingStoppedAt: afterCapture.stoppedAt,
      failure: null,
      queued: null,
      cleaning: false,
      recordingKey: 1
    }

    useAppStore.setState({ dictationState: 'stopping' })
    const releaseHost = claimInlineDictationHost(SCOPE)
    publishInlineDictationSession(session)

    render(<DictationHandoffHarness session={session} />)

    const inlineBar = screen.getByTestId('native-chat-dictation-bar')
    expect(inlineBar.textContent).toContain('0:00')
    expect(screen.queryByTestId('dictation-indicator')).toBeNull()

    // Hand off from inline bar to floating pill seconds later; timer must stay at 0:00.
    now.mockReturnValue(14_000)
    act(() => releaseHost())

    expect(screen.queryByTestId('native-chat-dictation-bar')).toBeNull()
    const pill = screen.getByTestId('dictation-indicator')
    expect(pill.textContent).toContain('0:00')

    now.mockReturnValue(20_000)
    expect(pill.textContent).toContain('0:00')
  })

  it('keeps the frozen stopped duration across an inline-to-floating handoff', () => {
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(1_000)
    const started = startDictationClock(IDLE_DICTATION_CLOCK, 'listening')

    now.mockReturnValue(11_000)
    const stopped = transitionDictationClock(started, 'stopping')

    const session: DictationInlineSession = {
      scopeKey: SCOPE,
      captureLive: true,
      recordingStartedAt: stopped.startedAt,
      recordingStoppedAt: stopped.stoppedAt,
      failure: null,
      queued: null,
      cleaning: false,
      recordingKey: 2
    }

    useAppStore.setState({ dictationState: 'stopping' })
    const releaseHost = claimInlineDictationHost(SCOPE)
    publishInlineDictationSession(session)

    render(<DictationHandoffHarness session={session} />)

    expect(screen.getByTestId('native-chat-dictation-bar').textContent).toContain('0:10')

    now.mockReturnValue(25_000)
    act(() => releaseHost())

    expect(screen.getByTestId('dictation-indicator').textContent).toContain('0:10')
  })
})

describe('hold-to-talk window release scoping', () => {
  function enableHoldMode(): ReturnType<typeof useAppStore.getState>['settings'] {
    const prevSettings = useAppStore.getState().settings
    const defaults = getDefaultSettings('/tmp')
    useAppStore.setState({
      settings: {
        ...defaults,
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationMode: 'hold' }
      }
    })
    return prevSettings
  }

  it('does not stop a newer recording when a cancelled hold pointer is later released', () => {
    const prevSettings = enableHoldMode()
    const actions: string[] = []
    const onControl = (event: Event): void => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') {
        actions.push(event.detail)
      }
    }
    document.addEventListener(DICTATION_CONTROL_EVENT, onControl)

    try {
      const textareaRef = { current: { focus: vi.fn() } }
      const { result } = renderHook(() => useNativeChatDictation(textareaRef, false))

      act(() => result.current.startHoldDictation(1))
      expect(actions).toEqual(['start'])

      act(() => useAppStore.setState({ dictationState: 'listening' }))
      // User cancels the pointer-started recording while still holding the pointer.
      act(() => {
        dispatchDictationControl('cancel')
        useAppStore.setState({ dictationState: 'idle' })
      })

      // A newer recording starts (e.g. via keyboard shortcut) before pointerup arrives.
      act(() => useAppStore.setState({ dictationState: 'listening' }))
      actions.length = 0

      act(() => {
        window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))
      })
      expect(actions).toEqual([])
    } finally {
      document.removeEventListener(DICTATION_CONTROL_EVENT, onControl)
      useAppStore.setState({ settings: prevSettings })
    }
  })

  it('ignores releases from other pointers and binds start/stop with matching hold IDs', () => {
    const prevSettings = enableHoldMode()
    const events: { action: string; holdId: number | undefined }[] = []
    const onControl = (event: Event): void => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') {
        events.push({ action: event.detail, holdId: getDictationControlHoldId(event) })
      }
    }
    document.addEventListener(DICTATION_CONTROL_EVENT, onControl)

    try {
      const textareaRef = { current: { focus: vi.fn() } }
      const { result } = renderHook(() => useNativeChatDictation(textareaRef, false))

      act(() => result.current.startHoldDictation(7))
      expect(events).toHaveLength(1)
      const startHoldId = events[0].holdId
      expect(startHoldId).toBeTypeOf('number')

      // Another touch lifting elsewhere or on the button must not end pointer 7's hold.
      act(() => {
        result.current.stopHoldDictation(8)
        window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 8 }))
        window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 8 }))
      })
      expect(events).toHaveLength(1)

      // Releasing the initiating pointer stops with the same hold ID.
      act(() => {
        window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7 }))
      })
      expect(events).toEqual([
        { action: 'start', holdId: startHoldId },
        { action: 'stop', holdId: startHoldId }
      ])
    } finally {
      document.removeEventListener(DICTATION_CONTROL_EVENT, onControl)
      useAppStore.setState({ settings: prevSettings })
    }
  })

  it('keeps the hold armed when the IME owns Escape', () => {
    const prevSettings = enableHoldMode()
    const actions: string[] = []
    const onControl = (event: Event): void => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') {
        actions.push(event.detail)
      }
    }
    document.addEventListener(DICTATION_CONTROL_EVENT, onControl)

    try {
      const textareaRef = { current: { focus: vi.fn() } }
      const { result } = renderHook(() => useNativeChatDictation(textareaRef, false))

      act(() => result.current.startHoldDictation(3))
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
      })

      act(() => {
        result.current.stopHoldDictation(3)
      })
      expect(actions).toEqual(['start', 'stop'])
    } finally {
      document.removeEventListener(DICTATION_CONTROL_EVENT, onControl)
      useAppStore.setState({ settings: prevSettings })
    }
  })

  it('rejects stale hold-ID stops and keeps a newer hold when an unkeyed start fails', () => {
    const owner = createDictationHoldOwnership()
    owner.claim(1)
    expect(owner.owns(1)).toBe(true)

    owner.clear()
    owner.claim(undefined)
    expect(owner.owns(1)).toBe(false)
    expect(owner.owns(undefined)).toBe(true)

    // A superseded keyboard start failing with release(undefined) must not clear a newer pointer hold.
    owner.claim(2)
    owner.release(undefined)
    expect(owner.owns(2)).toBe(true)
  })
})

describe('held Enter across inline-to-editor transition', () => {
  it('swallows Enter repeats after the inline bar unmounts until keyup', () => {
    const chatRoot = document.createElement('div')
    chatRoot.setAttribute('data-native-chat-root', '')
    chatRoot.tabIndex = 0
    const editor = document.createElement('textarea')
    const editorPlainEnters: boolean[] = []
    editor.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        editorPlainEnters.push(event.repeat)
      }
    })
    const barHost = document.createElement('div')
    chatRoot.append(editor, barHost)
    document.body.append(chatRoot)
    chatRoot.focus()

    const session: DictationInlineSession = {
      scopeKey: SCOPE,
      captureLive: true,
      recordingStartedAt: 1_000,
      recordingStoppedAt: null,
      failure: null,
      queued: null,
      cleaning: false,
      recordingKey: 3
    }
    const onSend = vi.fn()
    useAppStore.setState({ dictationState: 'listening' })

    const { unmount } = render(
      <TooltipProvider>
        <NativeChatComposerDictationBar session={session} sendDisabled={false} onSend={onSend} />
      </TooltipProvider>,
      { container: barHost }
    )

    // Initial body-focused plain Enter queues send in the inline bar.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    })
    expect(onSend).toHaveBeenCalledTimes(1)

    // Inline bar unmounts and focus returns to the editor while Enter is still held.
    unmount()
    editor.focus()

    // A modifier repeat (e.g. Shift+Enter) must not disarm the guard before Enter keyup.
    act(() => {
      editor.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          repeat: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      )
      editor.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          repeat: true,
          bubbles: true,
          cancelable: true
        })
      )
    })
    expect(editorPlainEnters).toEqual([])

    // After keyup, a fresh intentional Enter reaches the editor normally.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }))
      editor.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          repeat: false,
          bubbles: true,
          cancelable: true
        })
      )
    })
    expect(editorPlainEnters).toEqual([false])
  })
})

describe('failed-recording target retention after draft handover', () => {
  it('resolves the live replacement composer from scopeKey instead of the stale removed root', () => {
    const oldRoot = document.createElement('div')
    const replacementChat = document.createElement('div')
    replacementChat.setAttribute('data-native-chat-root', '')
    replacementChat.tabIndex = 0
    const replacementComposer = document.createElement('div')
    replacementChat.append(replacementComposer)
    document.body.append(replacementChat)
    replacementChat.focus()

    const unregister = registerDictationComposerTarget(
      replacementComposer,
      () => true,
      'agent-session:replacement'
    )
    const releaseHost = claimInlineDictationHost('agent-session:replacement')

    try {
      const target = {
        kind: 'composer' as const,
        root: oldRoot,
        insert: () => true,
        scopeKey: 'pending-worktree-creation:old'
      }
      followDictationDraft(target)
      moveDictationDraft('pending-worktree-creation:old', 'agent-session:replacement')
      expect(target.scopeKey).toBe('agent-session:replacement')

      const keptRef = {
        current: createDictationKeptRecording(target, createDictationTranscriptDelivery(), {})
      }
      const captured = captureDictationInsertionTarget('error', keptRef)
      expect(captured).toEqual({ target, inherited: true })
      expect(resolveReadyDictationInsertionTarget(captured, 'error', keptRef)).toBe(target)

      // If focus moves to another chat's editable while model readiness waits, drop the inherited target
      // instead of capturing the newly focused editable.
      const otherChat = document.createElement('div')
      otherChat.setAttribute('data-native-chat-root', '')
      const otherComposer = document.createElement('div')
      const otherInput = document.createElement('textarea')
      otherComposer.append(otherInput)
      otherChat.append(otherComposer)
      document.body.append(otherChat)
      const unregisterOther = registerDictationComposerTarget(
        otherComposer,
        () => true,
        'agent-session:other'
      )
      try {
        otherInput.focus()
        expect(resolveReadyDictationInsertionTarget(captured, 'error', keptRef)).toBeNull()
      } finally {
        unregisterOther()
      }
    } finally {
      releaseHost()
      unregister()
    }
  })
})
