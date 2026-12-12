// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  clearLaunchDraftSourcesForTests,
  nativeChatLaunchPromptDraftScopeKey,
  readLaunchSetupOptions
} from '../native-chat/drafts/native-chat-launch-draft-source'
import { useAgentPickerSetup } from './agent-launch-picker-drafts'

const ENTRY: AgentPickerEntry = {
  agent: 'antigravity',
  label: 'Antigravity',
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: { options: {} },
  structured: { options: {} },
  catalog: { origin: 'unknown' }
}
const CHOSEN: AgentPickerDraft = {
  ...agentPickerDraft(ENTRY),
  choices: { model: 'gemini-4-neon', options: { effort: 'xhigh' } }
}

beforeEach(() => clearLaunchDraftSourcesForTests())

it('consumes the authored setup after a launch, as it consumes the prompt', () => {
  const { result, rerender } = renderHook(
    ({ open }: { open: boolean }) => useAgentPickerSetup({ entry: ENTRY, open }),
    { initialProps: { open: true } }
  )
  act(() => result.current.change(CHOSEN))
  expect(result.current.draft.choices).toEqual(CHOSEN.choices)

  let accepted: AgentPickerDraft | false = false
  act(() => {
    accepted = result.current.accept(CHOSEN)
    result.current.consume(accepted || undefined)
  })
  expect(accepted).not.toBe(false)

  rerender({ open: false })
  rerender({ open: true })
  expect(result.current.draft.choices).toEqual({})
  expect(readLaunchSetupOptions(nativeChatLaunchPromptDraftScopeKey('', ENTRY.agent))).toBe(
    undefined
  )
})

it('keeps an edit authored while an accepted launch is still pending', () => {
  const { result } = renderHook(() => useAgentPickerSetup({ entry: ENTRY, open: true }))
  act(() => result.current.change(CHOSEN))
  let accepted: AgentPickerDraft | false = false
  act(() => {
    accepted = result.current.accept(CHOSEN)
  })
  const acceptedDraft = accepted === false ? undefined : accepted
  if (!acceptedDraft) {
    throw new Error('the setup refused the drafted launch')
  }
  const edited: AgentPickerDraft = {
    ...CHOSEN,
    choices: { ...CHOSEN.choices, options: { effort: 'low' } }
  }

  act(() => result.current.change(edited))
  act(() => result.current.consume(acceptedDraft))

  const scope = nativeChatLaunchPromptDraftScopeKey('', ENTRY.agent)
  expect(readLaunchSetupOptions(scope)?.choices).toEqual(edited.choices)
  act(() => result.current.consume(edited))
  expect(readLaunchSetupOptions(scope)).toBe(undefined)
})
