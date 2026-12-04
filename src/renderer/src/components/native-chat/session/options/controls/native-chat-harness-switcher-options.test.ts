import { expect, it, vi } from 'vitest'
import {
  buildHarnessSwitcherChatEntries,
  commitHarnessRailPick,
  harnessDraftEditCommit,
  harnessRailPick
} from './native-chat-harness-switcher-options'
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
  expect(switchTo.mock.calls).toEqual([['codex', { model: 'gpt-6.2-sol' }]])
  expect(notePick).toHaveBeenCalledTimes(1)
})

it('keeps the picker open while another agent’s effort is stepped', () => {
  expect(harnessDraftEditCommit('choice')).toEqual({ close: false })
  expect(harnessDraftEditCommit('speed')).toEqual({ close: false })
})
