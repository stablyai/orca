import { expect, it } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  harnessWarmUpHolder,
  registerHarnessWarmUp,
  requestHarnessWarmUp,
  resetHarnessWarmUpForTests
} from './HarnessSwitcherWarmUp'
import {
  buildHarnessSwitcherChatEntries,
  liveHarnessPick
} from './native-chat-harness-switcher-options'

const select = (id: string, currentValue: string): SessionOptionDescriptor => ({
  id,
  label: id,
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: { type: 'select', currentValue, choices: [] }
})

it('writes the running agent’s model before its levels, and only what changed', () => {
  const fast: SessionOptionDescriptor = {
    ...select('fastMode', ''),
    kind: { type: 'boolean', currentValue: false }
  }
  const live = [select('effort', 'low'), fast, select('model', 'a'), select('mode', 'x')]
  const writes = liveHarnessPick(
    { effort: 'high', fastMode: 'true', model: 'b', mode: 'y', serviceTier: 'flex' },
    live
  )
  expect(writes.map(([row, value]) => [row.id, value])).toEqual([
    ['model', 'b'],
    ['effort', 'high'],
    ['fastMode', true]
  ])
  expect(liveHarnessPick({ model: 'a', effort: 'low' }, live)).toEqual([])
})

it('gives the running agent its live level as the chat default, so no Default level is offered', () => {
  const claude: AgentPickerEntry = {
    agent: 'claude',
    label: 'Claude',
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: { origin: 'unknown' },
    catalogRead: 'settled'
  }
  const codex: AgentPickerEntry = { ...claude, agent: 'codex', label: 'Codex' }
  const [live, other] = buildHarnessSwitcherChatEntries([claude, codex], 'claude', 'claude', 'high')
  expect(live.structured.options).toEqual({ effort: 'high' })
  expect(other.structured.options).toBeUndefined()
  // Before inventory lists the running agent, its stand-in entry carries the level too.
  const [fallback] = buildHarnessSwitcherChatEntries([codex], 'claude', 'claude', 'high')
  expect(fallback).toMatchObject({ agent: 'claude', structured: { options: { effort: 'high' } } })
})

it('hands the warm agent read to the next shown composer when its holder leaves', () => {
  const [a, b, c] = [Symbol('a'), Symbol('b'), Symbol('c')]
  const releaseA = registerHarnessWarmUp(a)
  const releaseB = registerHarnessWarmUp(b)
  // Nothing reads until a picker button is first hovered or focused.
  expect(harnessWarmUpHolder()).toBeNull()
  requestHarnessWarmUp()
  expect(harnessWarmUpHolder()).toBe(a)
  releaseA()
  expect(harnessWarmUpHolder()).toBe(b)
  const releaseC = registerHarnessWarmUp(c)
  releaseB()
  expect(harnessWarmUpHolder()).toBe(c)
  releaseC()
  expect(harnessWarmUpHolder()).toBeNull()
  resetHarnessWarmUpForTests()
})
