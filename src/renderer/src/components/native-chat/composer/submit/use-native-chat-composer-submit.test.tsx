// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatComposerSubmit } from './use-native-chat-composer-submit'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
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
        sendPty: () => true,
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
