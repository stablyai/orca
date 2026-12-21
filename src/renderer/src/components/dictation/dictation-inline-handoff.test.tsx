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
import { DICTATION_CONTROL_EVENT, dispatchDictationControl } from './dictation-control-events'
import { DictationIndicator } from './DictationIndicator'
import {
  captureDictationInsertionTarget,
  claimInlineDictationHost,
  IDLE_DICTATION_CLOCK,
  publishInlineDictationSession,
  resetInlineDictationStore,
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
  resetInlineDictationStore()
  useAppStore.setState({
    dictationState: 'idle',
    liveText: NO_DICTATION_LIVE_TEXT
  })
})

afterEach(() => {
  cleanup()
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
  it('does not stop a newer recording when a cancelled hold pointer is later released', () => {
    const prevSettings = useAppStore.getState().settings
    const defaults = getDefaultSettings('/tmp')
    useAppStore.setState({
      settings: {
        ...defaults,
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationMode: 'hold' }
      }
    })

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

      act(() => result.current.startHoldDictation())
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
        window.dispatchEvent(new Event('pointerup'))
      })
      expect(actions).toEqual([])
    } finally {
      document.removeEventListener(DICTATION_CONTROL_EVENT, onControl)
      useAppStore.setState({ settings: prevSettings })
    }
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
      expect(captureDictationInsertionTarget('error', keptRef)).toBe(target)
    } finally {
      releaseHost()
      unregister()
    }
  })
})
