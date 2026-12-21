// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionOptionState } from '../../../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { useNativeChatComposerError } from '../controls/use-native-chat-composer-notice'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatComposerSubmit } from './use-native-chat-composer-submit'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

it('reports a send blocked by a Plan switch and waits for an explicit retry', async () => {
  const draft = 'review the release'
  const snapshot = structuredAgentSessionOptionSnapshot({
    ...createStructuredAgentSessionOptionState('codex', null),
    interactionModeSupported: true
  })
  const switching = Promise.withResolvers<void>()
  const sendStructured = vi.fn(async () => true)
  const { result: error } = renderHook(() =>
    useNativeChatComposerError({
      working: false,
      prompt: false,
      background: false,
      sending: false,
      retry: false
    })
  )
  const structuredTransport: NativeChatStructuredComposerTransport = {
    sessionId: 'plan-switch',
    runtime: 'local',
    runtimeEnvironmentId: null,
    capturePresentation: () => () => true,
    send: vi.fn(),
    dispatchCommand: vi.fn(),
    onError: error.current.reportComposerError,
    optionSnapshot: snapshot,
    optionsSurface: {
      getSnapshot: () => snapshot,
      admits: (id, value) => id === 'interactionMode' && value === 'plan',
      setOption: () => switching.promise.then(() => ({ snapshot })),
      invokeAction: vi.fn(),
      subscribe: () => () => {}
    }
  }
  const { result } = renderHook(() =>
    useNativeChatComposerSubmit({
      structuredTransport,
      agent: 'codex',
      draftScopeKey: 'plan-switch',
      draft,
      caret: draft.length,
      textareaRef: { current: null },
      imageAttachments: [],
      disabled: false,
      sendPty: vi.fn(),
      sendStructured,
      setDraft: vi.fn(),
      setCaret: vi.fn()
    })
  )

  act(() => {
    result.current.planMode?.toggle()
    result.current.send()
  })
  expect(sendStructured).not.toHaveBeenCalled()
  expect(result.current.planMode?.sendHeld).toBe(true)

  await act(async () => switching.resolve())
  expect(error.current.composerError).not.toBeNull()
  expect(sendStructured).not.toHaveBeenCalled()

  act(() => result.current.send())
  expect(sendStructured).toHaveBeenCalledExactlyOnceWith(draft, [])
})

it('leaves goal mode with the draft kept when goals are off, so the next send is a message', async () => {
  const draftScopeKey = 'goals-disabled'
  const draft = 'ship the release'
  updateNativeChatComposerDraft(draftScopeKey, { text: draft }, 'immediate')
  const setObjective = vi.fn(async () => 'goalsDisabled' as const)
  const sendStructured = vi.fn(async () => true)
  const setDraft = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a goal-mode send reads only these transport members.
  const structuredTransport = {
    threadGoal: { setObjective },
    onSubmitted: () => {},
    capturePresentation: () => () => true,
    optionSnapshot: []
  } as unknown as NativeChatStructuredComposerTransport
  const { result, rerender } = renderHook(
    (props: { draft: string }) =>
      useNativeChatComposerSubmit({
        structuredTransport,
        agent: 'codex',
        draftScopeKey,
        draft: props.draft,
        caret: props.draft.length,
        textareaRef: { current: null },
        imageAttachments: [],
        disabled: false,
        sendPty: () => {},
        sendStructured,
        setDraft,
        setCaret: () => {}
      }),
    { initialProps: { draft: '/goal' } }
  )
  act(() => result.current.send())
  expect(result.current.goalMode.active).toBe(true)
  rerender({ draft })
  setDraft.mockClear()
  await act(async () => result.current.send())
  expect(setObjective).toHaveBeenCalledWith(draft)
  expect(result.current.goalMode.active).toBe(false)
  expect(setDraft).not.toHaveBeenCalledWith('')
  act(() => result.current.send())
  expect(setObjective).toHaveBeenCalledTimes(1)
  expect(sendStructured).toHaveBeenCalledWith(draft, [])
})

it('reports the mention hold reason on Enter, clears it when the hold ends, and preserves unrelated errors', () => {
  const draftScopeKey = 'mention-hold-enter'
  const draft = '@bot hello'
  updateNativeChatComposerDraft(draftScopeKey, { text: draft }, 'immediate')
  const sendStructured = vi.fn(async () => true)
  const setDraft = vi.fn()
  const causes = {
    working: false,
    stopping: false,
    prompt: false,
    sending: false,
    rewinding: false,
    command: false,
    queued: false,
    background: false,
    retry: false
  }
  const { result, rerender } = renderHook(
    (props: { held: boolean }) => {
      const error = useNativeChatComposerError(causes, 'session-1')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: held submit reads only onError.
      const structuredTransport = {
        onError: error.reportComposerError
      } as unknown as NativeChatStructuredComposerTransport
      const submit = useNativeChatComposerSubmit({
        structuredTransport,
        agent: 'codex',
        draftScopeKey,
        draft,
        caret: draft.length,
        textareaRef: { current: null },
        imageAttachments: [],
        disabled: false,
        held: props.held,
        heldReason: props.held ? "Checking the bot's chat…" : undefined,
        sendPty: () => {},
        sendStructured,
        setDraft,
        setCaret: () => {}
      })
      return { ...error, ...submit }
    },
    { initialProps: { held: true } }
  )
  act(() => result.current.send())
  expect(result.current.composerError?.text).toBe("Checking the bot's chat…")
  expect(sendStructured).not.toHaveBeenCalled()
  expect(setDraft).not.toHaveBeenCalled()

  // Ending the mention hold clears the mention-hold error automatically.
  rerender({ held: false })
  expect(result.current.composerError).toBeNull()

  // An unrelated error reported before the hold ends is preserved when the hold releases.
  rerender({ held: true })
  act(() => result.current.send())
  expect(result.current.composerError?.text).toBe("Checking the bot's chat…")
  act(() => result.current.reportComposerError('Unrelated send failure'))
  rerender({ held: false })
  expect(result.current.composerError?.text).toBe('Unrelated send failure')
})
