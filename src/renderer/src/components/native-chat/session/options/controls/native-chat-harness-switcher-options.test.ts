import { expect, it, vi } from 'vitest'
import {
  buildHarnessSwitcherChatEntries,
  commitHarnessRailPick,
  harnessDraftEditCommit,
  harnessRailPick
} from './native-chat-harness-switcher-options'
import {
  applyLiveSearchPick,
  isLiveAgentPick,
  mergeStagedSearchPick
} from './native-chat-harness-search-pick'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'

const entry = (agent: 'claude' | 'codex', chat: boolean): AgentPickerEntry => ({
  agent,
  label: agent,
  rows: [{ kind: 'cli', agent, chat: true }],
  surfaces: chat ? ['chat', 'terminal'] : ['terminal'],
  defaultSurface: chat ? 'chat' : 'terminal',
  terminal: {},
  structured: { model: 'gpt-6.2-sol' },
  catalog: { origin: 'probe', fetchedAt: 1, models: [] },
  catalogRead: 'settled'
})

it('commits another chat agent as the pending switch with its chat default model', () => {
  expect(harnessRailPick('codex', 'claude', 'claude', entry('codex', true))).toEqual({
    agent: 'codex',
    options: { model: 'gpt-6.2-sol' }
  })
})

it('cancels a pending switch when the active agent is picked again', () => {
  expect(harnessRailPick('claude', 'claude', 'codex', entry('claude', true))).toEqual({
    agent: 'claude'
  })
})

it('cancels a switch still in flight, before the selected agent shows it', () => {
  expect(harnessRailPick('claude', 'claude', 'claude', entry('claude', true), true)).toEqual({
    agent: 'claude'
  })
  expect(harnessRailPick('claude', 'claude', 'claude', entry('claude', true))).toBeNull()
})

it('changes nothing for the agent already selected, or for one without chat', () => {
  expect(harnessRailPick('codex', 'claude', 'codex', entry('codex', true))).toBeNull()
  expect(harnessRailPick('codex', 'claude', 'claude', entry('codex', false))).toBeNull()
})

it('keeps the live agent at its menu position, so a rail pick never reorders the rail', () => {
  const rail = buildHarnessSwitcherChatEntries([entry('claude', true)], 'codex', 'codex', [
    'claude',
    'codex',
    'grok'
  ])
  expect(rail.map((candidate) => candidate.agent)).toEqual(['claude', 'codex'])
})

it('switches once per pick: picking the agent it already switched to calls nothing again', () => {
  const switchTo = vi.fn(async () => true)
  const notePick = vi.fn()
  const entries = [entry('claude', true), entry('codex', true)]
  commitHarnessRailPick(
    'codex',
    { activeAgent: 'claude', selectedAgent: 'claude', switching: false, switchTo },
    entries,
    notePick,
    () => {}
  )
  commitHarnessRailPick(
    'codex',
    { activeAgent: 'claude', selectedAgent: 'codex', switching: false, switchTo },
    entries,
    notePick,
    () => {}
  )
  commitHarnessRailPick(
    'codex',
    { activeAgent: 'codex', selectedAgent: 'codex', switching: false, switchTo },
    entries,
    notePick,
    () => {}
  )
  expect(switchTo.mock.calls).toEqual([['codex', { model: 'gpt-6.2-sol' }, undefined]])
  expect(notePick).toHaveBeenCalledTimes(1)
})

// Ids no catalog lists, so each result model stands for itself.
const result = (id: string, efforts: string[], chatEfforts: string[] = []) => ({
  id,
  label: id,
  isDefault: false,
  efforts: efforts.map((value) => ({ value, label: value })),
  chatEfforts: chatEfforts.map((value) => ({ value, label: value }))
})

it("drops a staged level the search result's model doesn't offer, and keeps one it does", () => {
  const staged = { model: 'test-sol', effort: 'ultra' }
  const codex = entry('codex', true)
  expect(
    mergeStagedSearchPick(staged, { model: 'test-a' }, codex, result('test-a', ['high', 'xhigh']))
  ).toEqual({ model: 'test-a' })
  expect(
    mergeStagedSearchPick(staged, { model: 'test-b' }, codex, result('test-b', ['high', 'ultra']))
  ).toEqual({ model: 'test-b', effort: 'ultra' })
  expect(
    mergeStagedSearchPick(
      staged,
      { model: 'test-a', effort: 'high' },
      codex,
      result('test-a', ['high'])
    )
  ).toEqual({ model: 'test-a', effort: 'high' })
  // A chat-only level counts: the switch lands in a chat.
  expect(
    mergeStagedSearchPick(
      { model: 'test-opus', effort: 'ultracode' },
      { model: 'test-opus-2' },
      entry('claude', true),
      result('test-opus-2', ['high'], ['ultracode'])
    )
  ).toEqual({ model: 'test-opus-2', effort: 'ultracode' })
})

it('waits for a level while the model write is pending, even when the optimistic model matches', () => {
  const set = vi.fn()
  const defer = vi.fn()
  const descriptor = (id: string, current: string, values: string[]) => ({
    id,
    label: id,
    transport: 'agent-session' as const,
    settable: true,
    valueSource: 'reported' as const,
    kind: {
      type: 'select' as const,
      currentValue: current,
      choices: values.map((value) => ({ value, label: value }))
    }
  })
  const effort = descriptor('effort', 'medium', ['low', 'medium', 'high'])
  applyLiveSearchPick(
    { model: 'sonnet', effort: 'high' },
    descriptor('model', 'sonnet', ['opus', 'sonnet']),
    [effort],
    set,
    true,
    defer
  )
  expect(set).not.toHaveBeenCalledWith(effort, 'high')
  expect(defer).toHaveBeenCalledWith('sonnet', 'high', true)
})

it('drops a search pick of another model while a model write is pending, as the model list does', () => {
  const set = vi.fn()
  const defer = vi.fn()
  const model = {
    id: 'model',
    label: 'model',
    transport: 'agent-session' as const,
    settable: true,
    valueSource: 'reported' as const,
    kind: {
      type: 'select' as const,
      currentValue: 'sonnet',
      choices: [{ value: 'sonnet', label: 'sonnet' }]
    }
  }
  applyLiveSearchPick({ model: 'opus', effort: 'high' }, model, [], set, true, defer)
  expect(set).not.toHaveBeenCalled()
  expect(defer).not.toHaveBeenCalled()
})

it("drops another agent's pick only for the running agent's model or level, not Speed", () => {
  const model = { id: 'model' }
  expect(isLiveAgentPick({ id: 'model' }, model)).toBe(true)
  expect(isLiveAgentPick({ id: 'effort' }, model)).toBe(true)
  expect(isLiveAgentPick({ id: 'fastMode' }, model)).toBe(false)
  expect(isLiveAgentPick({ id: 'serviceTier' }, model)).toBe(false)
})

it('keeps the picker open while another agent’s effort is stepped', () => {
  expect(harnessDraftEditCommit('choice')).toEqual({ close: false })
  expect(harnessDraftEditCommit('speed')).toEqual({ close: false })
})

it('takes no live search pick on a read-only model, and reports it dropped so the picker stays open', () => {
  const set = vi.fn()
  const model = {
    id: 'model',
    label: 'model',
    transport: 'agent-session' as const,
    settable: false,
    valueSource: 'reported' as const,
    kind: { type: 'select' as const, currentValue: 'haiku', choices: [] }
  }
  expect(applyLiveSearchPick({ model: 'sonnet' }, model, [], set, false)).toBe(false)
  expect(set).not.toHaveBeenCalled()
  // A pending write holds another model's pick too.
  expect(
    applyLiveSearchPick({ model: 'sonnet' }, { ...model, settable: true }, [], set, true)
  ).toBe(false)
})
