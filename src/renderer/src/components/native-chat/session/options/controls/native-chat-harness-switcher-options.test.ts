import { expect, it } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { claimHarnessWarmUp, releaseHarnessWarmUp } from './HarnessSwitcherEntries'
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

it('writes the running agent’s model before its levels, only what changed, and sends the rest', () => {
  const fast: SessionOptionDescriptor = {
    ...select('fastMode', ''),
    kind: { type: 'boolean', currentValue: false }
  }
  const live = [select('effort', 'low'), fast, select('model', 'a'), select('mode', 'x')]
  const pick = liveHarnessPick(
    { effort: 'high', fastMode: 'true', model: 'b', mode: 'y', serviceTier: 'flex' },
    live
  )
  expect(pick.writes.map(([row, value]) => [row.id, value])).toEqual([
    ['model', 'b'],
    ['effort', 'high'],
    ['fastMode', true]
  ])
  // No live service tier row: the next send carries it.
  expect(pick.leftover).toEqual({ serviceTier: 'flex' })
  expect(liveHarnessPick({ model: 'a', effort: 'low' }, live)).toEqual({
    writes: [],
    leftover: undefined
  })
  // A model without a live level row still gets the picked level, through the send.
  expect(liveHarnessPick({ model: 'opus', effort: 'max' }, [select('model', 'haiku')])).toEqual({
    writes: [[select('model', 'haiku'), 'opus']],
    leftover: { effort: 'max' }
  })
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
})

it('lets one composer hold the warm agent read at a time, and the next take it after', () => {
  const first = Symbol('first')
  const second = Symbol('second')
  expect(claimHarnessWarmUp(first)).toBe(true)
  expect(claimHarnessWarmUp(second)).toBe(false)
  releaseHarnessWarmUp(second)
  expect(claimHarnessWarmUp(second)).toBe(false)
  releaseHarnessWarmUp(first)
  expect(claimHarnessWarmUp(second)).toBe(true)
  releaseHarnessWarmUp(second)
})
