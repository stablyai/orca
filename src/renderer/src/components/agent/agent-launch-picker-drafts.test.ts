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

  act(() => {
    expect(result.current.accept(CHOSEN)).toBe(true)
    result.current.consume()
  })

  rerender({ open: false })
  rerender({ open: true })
  expect(result.current.draft.choices).toEqual({})
  expect(readLaunchSetupOptions(nativeChatLaunchPromptDraftScopeKey('', ENTRY.agent))).toBe(
    undefined
  )
})
