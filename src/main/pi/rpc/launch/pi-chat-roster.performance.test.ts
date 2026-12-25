import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import { captureRoster, rosterHarness } from './pi-chat-roster-test-harness'
import type { AgentStatusExtensionHarness } from '../../managed-extensions/agent-status/agent-status-extension-test-harness'
import {
  getPiAgentStatusExtensionSource,
  getPiChatRosterExtensionSource
} from '../../managed-extensions/agent-status/agent-status-extension-source'
import {
  complete,
  exitRunner,
  startChild,
  startWorkflow,
  WORKFLOW
} from '../../managed-extensions/agent-status/agent-status-subagent-event-fixtures'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const fallback = getPiChatRosterExtensionSource()

function countRosterVisits(pi: AgentStatusExtensionHarness) {
  let visits = 0
  for (const ids of [pi.rosterActive(), pi.rosterActive('nativeCandidates')]) {
    assert.isDefined(ids)
    ids[Symbol.iterator] = function* () {
      for (const id of ids.values()) {
        visits++
        yield id
      }
      return undefined
    }
  }
  return () => {
    const count = visits
    visits = 0
    return count
  }
}

it('bounds native snapshot visits to visible rows and promotes the next sibling', async () => {
  const pi = rosterHarness(fallback)
  const { chat } = await captureRoster(pi)
  const visits = countRosterVisits(pi)
  for (let i = 0; i < 1000; i++) {
    startChild(pi, `s${i}`)
  }
  await Promise.resolve()
  expect(chat.liveIds()).toHaveLength(256)
  expect(visits()).toBe(256)
  startChild(pi, 'tail')
  await Promise.resolve()
  exitRunner(pi, 'tail')
  await Promise.resolve()
  complete(pi, 's999')
  await Promise.resolve()
  expect(visits()).toBe(0)
  exitRunner(pi, 's0')
  await Promise.resolve()
  expect(chat.liveIds().at(-1)).toBe('s256')
  expect(visits()).toBe(256)
})

it('skips native rebuilds for lead starts and expiry but publishes children and late outcomes', async () => {
  const pi = rosterHarness(fallback)
  const { chat } = await captureRoster(pi)
  const visits = countRosterVisits(pi)
  for (let i = 0; i < 100; i++) {
    startChild(pi, `live-${i}`, 'other')
  }
  await Promise.resolve()
  const siblings = chat.liveIds()
  expect(siblings).toHaveLength(100)
  visits()
  startWorkflow(pi)
  await Promise.resolve()
  expect(visits()).toBe(0)
  startChild(pi, 'first')
  await Promise.resolve()
  expect(chat.liveIds()).toEqual([...siblings, 'first'])
  await pi.reloadPi()
  const resumed = await captureRoster(pi)
  let resumedVisits = countRosterVisits(pi)
  complete(pi, WORKFLOW)
  await Promise.resolve()
  expect(resumed.chat.liveIds()).toEqual(siblings)
  startWorkflow(pi)
  for (let i = 0; i < 12; i++) {
    startChild(pi, String(i))
    await Promise.resolve()
    exitRunner(pi, String(i))
    await Promise.resolve()
    if (i === 4) {
      await pi.reloadPi()
      await pi.callHook('session_start', { reason: 'reload' }, resumed.ctx)
      resumedVisits = countRosterVisits(pi)
    }
    resumedVisits()
    await vi.advanceTimersByTimeAsync(1000)
    expect(resumedVisits()).toBe(0)
    expect(pi.rosterDetails()?.has(String(i))).toBe(true)
    expect(pi.rosterSizes()).toEqual([102, 102, 1])
    expect(vi.getTimerCount()).toBe(1)
  }
  await vi.advanceTimersByTimeAsync(1000)
  expect(pi.rosterSizes()).toEqual([101, 101, 0])
  expect(vi.getTimerCount()).toBe(0)
  complete(pi, '0')
  await Promise.resolve()
  expect(resumed.evidence.at(-1)).toMatchObject({
    type: 'ended',
    handle: { id: '0' },
    outcome: 'succeeded'
  })
})

it('retires exited workflow children and accepts late outcomes and reused IDs', async () => {
  const pi = rosterHarness(fallback)
  const { chat, evidence } = await captureRoster(pi)
  for (let i = 1; i <= 1000; i++) {
    const id = `p${i}`
    pi.emitPiEvent('subagent:async-started', { id, mode: 'workflow' })
    startChild(pi, `c${i}`, id)
    await Promise.resolve()
    exitRunner(pi, `c${i}`)
    expect(vi.getTimerCount()).toBe(1)
    complete(pi, id)
    await Promise.resolve()
    expect(pi.rosterSizes()).toEqual([0, 0, 0])
    expect(vi.getTimerCount()).toBe(0)
  }
  complete(pi, 'c1')
  await Promise.resolve()
  expect(evidence.at(-1)).toMatchObject({
    type: 'ended',
    handle: { id: 'c1' },
    outcome: 'succeeded'
  })
  startChild(pi, 'c1')
  await Promise.resolve()
  expect(chat.liveIds()).toEqual(['c1'])
})

it('bounds visits for 1,000 completions and clears inherited children by parent', async () => {
  const pi = rosterHarness(getPiAgentStatusExtensionSource('pi'))
  await pi.callHook('session_start', {})
  for (let i = 0; i < 1000; i++) {
    startChild(pi, String(i))
  }
  await Promise.resolve()
  const details = pi.rosterDetails()
  assert.isDefined(details)
  let visits = 0
  details[Symbol.iterator] = function* () {
    for (const entry of details.entries()) {
      visits++
      yield entry
    }
    return undefined
  }
  for (let i = 0; i < 1000; i++) {
    complete(pi, String(i))
  }
  expect(visits).toBeLessThanOrEqual(1000)
  expect(pi.rosterSizes()).toEqual([0, 0, 0])

  startWorkflow(pi)
  startChild(pi, 'inherited')
  startChild(pi, 'other', 'another-parent')
  await pi.reloadPi()
  await pi.callHook('session_start', { reason: 'reload' })
  startChild(pi, 'current')
  complete(pi, WORKFLOW)
  expect([...details.keys()]).toEqual(['other', 'current'])
})

it('reconciles managed reload interval exits and starts while keeping quiet reloads silent', async () => {
  for (const n of [100, 1000]) {
    const cap = Math.min(n, 256)
    const pi = rosterHarness(getPiAgentStatusExtensionSource('pi'))
    const { chat, ctx } = await captureRoster(pi)
    for (let i = 0; i < n; i++) {
      startChild(pi, `s${i}`)
    }
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(cap)

    ctx.frames = 0
    await pi.reloadPi()
    await pi.callHook('session_start', { reason: 'reload' }, ctx)
    await Promise.resolve()
    expect(ctx.frames).toBe(0)
    expect(chat.liveIds()).toHaveLength(cap)

    await pi.reloadPi()
    exitRunner(pi, 's0')
    await pi.callHook('session_start', { reason: 'reload' }, ctx)
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(3000)
    expect(chat.liveIds()).not.toContain('s0')
    expect(chat.liveIds()).toHaveLength(n === 100 ? 99 : 256)
    if (n === 1000) {
      expect(chat.liveIds()).toContain('s256')
    }

    ctx.frames = 0
    await pi.reloadPi()
    for (let i = 1; i < n; i++) {
      exitRunner(pi, `s${i}`)
    }
    await pi.callHook('session_start', { reason: 'reload' }, ctx)
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(3000)
    expect(ctx.frames).toBe(1)
    expect(chat.liveIds()).toEqual([])
    expect(pi.rosterSizes()).toEqual([0, 0, 0])

    await pi.reloadPi()
    for (let i = 0; i < n; i++) {
      startChild(pi, `s${i}`)
    }
    await pi.callHook('session_start', { reason: 'reload' }, ctx)
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(cap)
    startChild(pi, 's0')
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(cap)
  }
})

function countRowEncodings() {
  let count = 0
  const original = Buffer.byteLength
  vi.spyOn(Buffer, 'byteLength').mockImplementation((value, encoding) => {
    if (typeof value === 'string' && value.startsWith('{"id":') && value.includes('"working"')) {
      count++
    }
    return original(value, encoding)
  })
  return () => count
}

it('bounds byte-limited fallback appends to one row encoding and preserves holes and promotion', async () => {
  const escaped = { mode: 'single', agent: '\u0007'.repeat(40), description: '\u0007'.repeat(160) }
  const rowEncodings = countRowEncodings()
  for (const rejected of [100, 1000]) {
    const pi = rosterHarness(fallback)
    vi.setSystemTime(1_700_000_000_000)
    const { chat, ctx } = await captureRoster(pi)
    for (let i = 0; i < 161 + rejected; i++) {
      pi.emitPiEvent('subagent:async-started', { id: `s${i}`, ...escaped })
    }
    await Promise.resolve()
    expect(chat.liveIds()).toHaveLength(161)

    const baseline = rowEncodings()
    ctx.frames = 0
    for (let sec = 0; sec < 12; sec++) {
      pi.emitPiEvent('subagent:async-started', { id: `c${sec}`, ...escaped })
      await Promise.resolve()
      exitRunner(pi, `c${sec}`)
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(rowEncodings() - baseline).toBe(12)
    expect(ctx.frames).toBe(0)

    for (let i = 0; i < 30; i++) {
      startChild(pi, `small${i}`)
      await Promise.resolve()
    }
    const smallFitted = chat.liveIds().filter((id) => id.startsWith('small'))
    expect(smallFitted).toHaveLength(21)
    expect(smallFitted.at(-1)).toBe('small20')

    exitRunner(pi, 's0')
    await Promise.resolve()
    expect(chat.liveIds()).not.toContain('s0')
    expect(chat.liveIds()).toContain('s161')
  }
})
