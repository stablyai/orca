import { GuideNotWritten } from '../protocol/acp-session-guidance'
import { afterEach, expect, it, vi } from 'vitest'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { HERMES_ACP_DIALECT } from '../acp-dialects/hermes-dialect'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { guidanceText } from './acp-guide-admission'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'

afterEach(disposeAgyHarnesses)
it('checks the unprefixed Hermes argument including Python whitespace and split blocks', () => {
  const text = (...parts: string[]) =>
    guidanceText(
      { kind: 'message', role: 'user', blocks: parts.map((text) => ({ type: 'text', text })) },
      ['reset']
    )
  expect(text('\u0085\u001C\u001F\uFEFF/reset')).toBeNull()
  expect(text('  /re', 'set')).toBeNull()
  expect(text('/steer /reset')).toBeNull()
  expect(text('  hi\nthere ', 'more ')).toBe('hi\nthere \nmore')
})
const harness = () => createAgyHarness({ hermes: true, answersEarlier: false })
async function pair(
  text = 'two',
  options: { numbered?: boolean; onCancelTimeout?: () => void; noTool?: boolean } = {}
) {
  const h = await createAgyHarness({ hermes: true, answersEarlier: false, ...options })
  h.send('m1', 'one')
  await tick()
  h.reply('primary')
  if (!options.noTool) {
    h.toolCall('T')
  }
  await tick()
  const reservation = h.turns.reserveGuide(
    'm2',
    text,
    h.lane.openTurnId ?? '',
    1,
    'gen-1',
    () => true
  )
  expect(reservation).toBeDefined()
  reservation?.commit()
  await tick()
  expect(h.prompts[1]?.params).toEqual({
    sessionId: 'acp-sess-1',
    prompt: [{ type: 'text', text: `/steer ${text}` }]
  })
  return h
}
it.each([true, false])(
  'separates the preview from adjacent primary text (numbered=%s)',
  async (numbered) => {
    const h = await pair('two', { numbered, noTool: true })
    h.reply('⏩ Steer queued for the active turn: two\n')
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    h.reply('continued')
    await tick()
    expect(h.turns.running).toBe(true)
    expect(h.settled().m2).toBe('sent')
    expect(h.replies().map((row) => row.text)).toEqual([
      'primary',
      '⏩ Steer queued for the active turn: two\n',
      'continued'
    ])
    expect(h.cancels()).toBe(0)
  }
)
it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true]
])('drops late primary tools after restart=%s opened=%s', async (restart, opened) => {
  const original = await pair()
  original.agent.reply(original.prompts[0]!, { stopReason: 'end_turn' })
  await tick()
  const h = restart ? await harness() : original
  const answer = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  if (restart) {
    h.turns.adoptGuide('m2', 'two', () => answer.promise, false, 'guide-cut')
  }
  expect(h.turns.running).toBe(true)
  h.reply('⏩ Steer queued for the active turn: two\n')
  await tick()
  expect(h.lane.openTurnId).toBeNull()
  if (opened) {
    h.reply('fallback')
  }
  await tick()
  h.lane.flush()
  const before = h.steps.length
  h.toolDone('T')
  await tick()
  h.lane.flush()
  expect(h.steps).toHaveLength(before)
  expect(!!h.lane.openTurnId).toBe(opened)
  h.toolCall('owned')
  await tick()
  const count = h.steps.length
  h.toolDone('owned')
  await tick()
  expect(h.steps.length).toBeGreaterThan(count)
  h.lane.flush()
  const completed = h.steps.length
  h.toolDone('owned')
  await tick()
  h.lane.flush()
  expect(h.steps).toHaveLength(completed)
  if (restart) {
    answer.resolve({ stopReason: 'end_turn' })
  } else {
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
  }
  await tick()
  expect(h.turns.running).toBe(false)
  expect(h.endedTurns()).toContain('m2')
})
it.each([0, 1])('reissues cancel once after prompt %s settles', async (first) => {
  const h = await pair()
  h.turns.stop(Date.now())
  h.agent.reply(h.prompts[first]!, { stopReason: 'cancelled' })
  await tick()
  expect(h.cancels()).toBe(1)
  expect(h.turns.running).toBe(true)
  h.agent.reply(h.prompts[1 - first]!, { stopReason: 'cancelled' })
  await tick()
  expect(h.cancels()).toBe(1)
  expect(h.settled().m2).toBe('not answered (stop)')
  expect(h.turns.running).toBe(false)
})

it('requires both a capable connection and the current Hermes command list', () => {
  const options = new AcpStructuredOptions(HERMES_ACP_DIALECT)
  const commands = [{ name: 'steer', description: 'guide' }]
  options.adoptCommands(commands)
  expect(options.textGuidance).toBe(false)
  options.guideCommand = 'steer'
  options.adoptCommands(commands)
  expect(options.textGuidance).toBe(true)
  options.adoptCommands([])
  expect(options.textGuidance).toBe(false)
})
it('holds a lost guide and ends the open fallback on teardown', async () => {
  const h = await pair()
  h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
  h.reply('fallback')
  await tick()
  h.turns.end('connection lost')
  expect(h.settled().m2).toBe('unknown')
  expect(h.endedTurns()).toEqual(['m1', 'm2'])
})
it('withdraws a reservation without writing if the primary ended during admission', async () => {
  const h = await harness()
  h.send('m1', 'one')
  h.reply('working')
  await tick()
  const ticket = h.turns.reserveGuide('m2', 'two', h.lane.openTurnId ?? '', 1, 'gen-1', () => true)
  h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
  await tick()
  ticket?.commit()
  expect(h.prompts).toHaveLength(1)
  expect(h.settled().m2).toBe('rejected')
})

it('keeps a multiline guide in one request and holds the flight until a late reply', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const h = await pair('line one\nline two')
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    await vi.advanceTimersByTimeAsync(30001)
    expect(h.settled().m2).toBe('unknown')
    expect(h.turns.running).toBe(true)
    expect(h.prompts).toHaveLength(2)
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.running).toBe(false)
    expect(h.settled().m2).toBe('sent')
  } finally {
    vi.useRealTimers()
  }
})

it('preserves the original Stop deadline across guide-only adoption without opening a fallback', async () => {
  const h = await harness()
  const answer = Promise.withResolvers<{ stopReason: 'cancelled' }>()
  h.turns.restoreGuideStop({ reason: 'stop', stoppedAt: 1200 })
  h.turns.adoptGuide('m2', 'two', () => answer.promise)
  expect(h.turns.stoppedAt).toBe(1200)
  h.reply('late')
  await tick()
  expect(h.lane.openTurnId).toBeNull()
  answer.resolve({ stopReason: 'cancelled' })
  await tick()
  expect(h.settled().m2).toBe('not answered (stop)')
  expect(h.turns.running).toBe(false)
})

it('restores a journaled fallback under Stop and closes it exactly once on cancellation', async () => {
  const h = await harness()
  const answer = Promise.withResolvers<{ stopReason: 'cancelled' }>()
  h.turns.restoreGuideStop({ reason: 'stop', stoppedAt: 1200 })
  h.turns.adoptGuide('m2', 'two', () => answer.promise, true)
  expect(h.lane.promptTurnIdentity('m2')).not.toBeNull()
  expect(h.steps).toHaveLength(0)
  answer.resolve({ stopReason: 'cancelled' })
  await tick()
  h.lane.flush()
  expect(h.endedTurns()).toEqual(['m2'])
  expect(h.lane.openTurnId).toBeNull()
  expect(h.turns.running).toBe(false)
  expect(h.settled().m2).toBe('not answered (stop)')
})

it('reports a refused guide as proven unwritten while leaving the primary running', async () => {
  const h = await harness()
  h.send('m1', 'one')
  await tick()
  h.turns.adoptGuide('m2', 'two', (_, reject) => {
    const error = new GuideNotWritten()
    reject(error)
    return Promise.reject(error)
  })
  await tick()
  expect(h.settlements.filter((row) => row.clientMessageId === 'm2')).toMatchObject([
    { state: 'rejected', rejection: { neverReachedAgent: true } }
  ])
  expect(h.turns.running).toBe(true)
  expect(h.cancels()).toBe(0)
})

it('bounds cancellation of an unconfirmed guide without releasing the waiting send', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const onCancelTimeout = vi.fn()
    const h = await pair('two', { onCancelTimeout })
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    await vi.advanceTimersByTimeAsync(30001)
    h.send('m3', 'next')
    await tick()
    expect(h.cancels()).toBe(1)
    expect(h.turns.acceptsRequests).toBe(false)
    await vi.advanceTimersByTimeAsync(30001)
    expect(onCancelTimeout).toHaveBeenCalledTimes(1)
    expect(h.settled().m2).toBe('unknown')
    expect(h.prompts).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})
it.each([true, false])(
  'preserves an admitted follow-up across permission cancellation (guide alone=%s)',
  async (alone) => {
    const h = await pair()
    if (alone) {
      h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
      await tick()
    }
    h.send('m3', 'next')
    const epoch = h.turns.withdrawalEpoch
    h.turns.interruptForPermissionTransition()
    await tick()
    expect(h.cancels()).toBe(1)
    expect(h.turns.withdrawalEpoch).toBe(epoch)
    if (!alone) {
      h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
      await tick()
      expect(h.cancels()).toBe(2)
      expect(h.turns.acceptsRequests).toBe(false)
    }
    expect(h.prompts).toHaveLength(2)
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    await tick()
    expect(h.settled().m2).toBe('not answered (stop)')
    expect(h.settled().m3).toBe('sent')
    expect(h.prompts[2]?.params).toMatchObject({ prompt: [{ type: 'text', text: 'next' }] })
  }
)
